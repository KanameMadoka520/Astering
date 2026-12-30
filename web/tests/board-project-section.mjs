import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { chromium, expect } from '@playwright/test'

const { base, password, widths, layout, output, project, view, lanes } = JSON.parse(readFileSync(0, 'utf8'))
assert.match(base, /^http:\/\/127\.0\.0\.1:[1-9]\d+$/)
assert.equal(process.env.DATABASE_URL, undefined)
const viewPath = '/api/v2/projects/' + project.id + '/views/' + view
const bucketsPath = viewPath + '/buckets/tasks'
const selector = '[data-project-section]'
const browser = await chromium.launch({ executablePath: process.env.BROWSER_PATH })

const taskState = (tasks) => tasks.map(({ id, done }) => [id, done]).sort(([a], [b]) => a - b)
const byLane = (items) => new Map(items.map((item) => [item.id, item]))
const counts = (tasks, pending) => ({
	open: tasks.filter((task) => !task.done).length,
	loaded: tasks.length,
	pending,
})

async function exercise(width) {
	const touch = width <= 390
	const context = await browser.newContext({
		locale: 'en-US',
		viewport: { width, height: touch ? 844 : 900 },
		isMobile: touch,
		hasTouch: touch,
		reducedMotion: 'reduce',
		serviceWorkers: 'block',
	})
	const page = await context.newPage()
	page.setDefaultTimeout(12000)
	const click = (locator) => (touch ? locator.tap() : locator.click())
	const button = (root, name) => root.getByRole('button', { name, exact: true })
	const report = { width, layout, results: {}, requests: [] }
	const problems = []
	let stage = 'login'
	let navigationCount = 0

	page.on('pageerror', (error) => problems.push(error.name))
	page.on('request', (request) => {
		const url = new URL(request.url())
		if (url.protocol === 'blob:' || url.protocol === 'data:') return
		if (url.origin !== base) {
			problems.push('external request')
			return
		}
		if (request.isNavigationRequest() && request.frame() === page.mainFrame()) navigationCount++
		if (url.pathname === bucketsPath || url.pathname === viewPath + '/tasks') {
			report.requests.push([
				url.pathname === bucketsPath ? 'buckets' : 'tasks',
				url.searchParams.get('page') ?? '1',
			])
		}
		if (!['GET', 'HEAD'].includes(request.method()) && url.pathname !== '/api/v2/user/token/refresh') {
			problems.push(request.method() + ' ' + url.pathname)
		}
	})

	const info = page.getByRole('dialog', { name: 'Project info', exact: true })
	const infoButton = button(page, 'Project info')
	const disclosure = info.locator('summary').filter({ hasText: 'Project terrain section' })
	const section = info.locator(selector)
	const graph = section.locator('figure svg[viewBox][aria-hidden="true"]')
	const select = section.getByRole('combobox', { name: 'Select column', exact: true })
	const station = (id) => page.locator('[data-station="' + id + '"]')
	const lane = (id) => page.locator('section[data-lane="' + id + '"]')
	const firstId = lanes[0].id

	async function openInfo() {
		await click(infoButton)
		await expect(disclosure).toBeVisible()
		await expect(section).toHaveCount(0)
	}

	async function expand() {
		if (touch) await click(disclosure)
		else await disclosure.press('Enter')
		await expect(section).toBeVisible()
		await expect(graph).toHaveCount(1)
		await expect(section).toContainText('Height shows the number of loaded open tasks')
	}

	async function closeInfo() {
		await click(button(info, 'Close'))
		await expect(info).toBeHidden()
		await expect(page.locator(selector)).toHaveCount(0)
	}

	async function checkCounts(label, expected) {
		const number = (name) =>
			section
				.locator('dl > div')
				.filter({
					has: page.getByText(name, { exact: true }),
				})
				.locator('dd')
		await expect(number('Open (loaded)')).toHaveText(String(expected.open))
		await expect(number('Loaded in scope')).toHaveText(String(expected.loaded))
		if (expected.pending > 0) {
			await expect(number('Not yet loaded in this column')).toHaveText(String(expected.pending))
			await expect(section).toContainText('Dashed marks identify columns with incomplete data.')
		} else {
			await expect(number('Not yet loaded in this column')).toHaveCount(0)
		}
		report.results[label] = expected
	}

	async function screenshot(label) {
		if (touch) {
			await expect
				.poll(() =>
					section.evaluate((root) => {
						const plot = root.querySelector('figure svg').getBoundingClientRect()
						const panel = root.closest('dialog').getBoundingClientRect()
						return plot.width > 0 && plot.left >= panel.left - 1 && plot.right <= panel.right + 1
					}),
				)
				.toBe(true)
			await expect
				.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1))
				.toBe(true)
		}
		await section.screenshot({ path: join(output, width + '-' + label + '.png') })
	}

	try {
		const login = await context.request.post(base + '/api/v2/login', {
			data: { username: 'editor', password },
		})
		assert.equal(login.status(), 200)
		const { token } = await login.json()
		async function read(url) {
			const result = await context.request.get(url, { headers: { Authorization: 'Bearer ' + token } })
			assert.equal(result.status(), 200, new URL(url).pathname)
			return result.json()
		}

		stage = 'initial board and API pages'
		const address =
			base + '/projects/' + project.id + '/' + view + (layout === 'directory' ? '?layout=ledger' : '')
		const [response] = await Promise.all([
			page.waitForResponse((response) => {
				const url = new URL(response.url())
				return url.pathname === bucketsPath && (url.searchParams.get('page') ?? '1') === '1'
			}),
			page.goto(address),
		])
		assert.equal(response.status(), 200)
		await expect(page.getByRole('heading', { name: project.title, level: 1, exact: true })).toBeVisible()
		await expect(station(firstId)).toHaveAttribute('aria-current', 'true')

		// Read both pages independently. Chromium can discard the initial response
		// body before the lazy board has finished mounting.
		const firstPage = byLane((await read(response.url())).items)
		const secondURL = new URL(response.url())
		secondURL.searchParams.set('page', '2')
		const secondPage = byLane((await read(secondURL.href)).items)
		const allTasks = (id) => [...(firstPage.get(id).tasks ?? []), ...(secondPage.get(id)?.tasks ?? [])]
		assert.deepEqual(
			lanes.map(({ id }) => firstPage.get(id).count),
			[37, 6, 4, 0],
		)
		assert.deepEqual(
			lanes.map(({ id }) => firstPage.get(id).tasks?.length ?? 0),
			[25, 6, 4, 0],
		)
		assert.deepEqual(
			lanes.map(({ id }) => counts(allTasks(id), 0).open),
			[28, 4, 0, 0],
		)
		assert.equal(secondPage.get(firstId).tasks.length, 12)
		assert.equal(new Set(allTasks(firstId).map((task) => task.id)).size, 37)
		const firstTasks = firstPage.get(firstId).tasks
		const fromAPI = counts(firstTasks, 12)
		assert.ok(fromAPI.open > 0 && fromAPI.open < 25)
		await expect(lane(firstId).getByRole('button', { name: 'Load more', exact: true })).toBeVisible()
		const initialReads = report.requests.slice()
		assert.deepEqual(initialReads, [['buckets', '1']])

		stage = 'disclosure and column selection'
		await openInfo()
		await expand()
		await expect(section).toContainText('Current board scope')
		await expect(select).toHaveValue(String(firstId))
		await expect(select.locator('option')).toHaveText(
			lanes.map(({ title }, index) => '0' + (index + 1) + ' · ' + title),
		)
		await checkCounts('first-page', fromAPI)
		const firstHeight = Number(await graph.locator('circle').getAttribute('cy'))
		await screenshot('partial')

		const reviewId = lanes[1].id
		await select.selectOption(String(reviewId))
		await checkCounts('review', { open: 4, loaded: 6, pending: 0 })
		const reviewHeight = Number(await graph.locator('circle').getAttribute('cy'))
		await select.selectOption(String(lanes[2].id))
		await checkCounts('completed', { open: 0, loaded: 4, pending: 0 })
		const zeroHeight = Number(await graph.locator('circle').getAttribute('cy'))
		assert.ok(
			firstHeight < reviewHeight && reviewHeight < zeroHeight,
			'plot follows the relative open counts',
		)
		await select.selectOption(String(lanes[3].id))
		await checkCounts('empty', { open: 0, loaded: 0, pending: 0 })
		await expect(section).toContainText('This column is empty.')
		assert.equal(Number(await graph.locator('circle').getAttribute('cy')), zeroHeight)

		await click(disclosure)
		await expect(section).toHaveCount(0)
		await expand()
		await expect(select).toHaveValue(String(firstId))
		await select.selectOption(String(reviewId))
		await click(button(section, 'Locate column'))
		await expect(info).toBeHidden()
		await expect(station(reviewId)).toHaveAttribute('aria-current', 'true')
		await expect(lane(reviewId).locator('h2')).toBeFocused()
		await expect(page).toHaveURL(address)
		await openInfo()
		await expand()
		await expect(select).toHaveValue(String(reviewId))
		await checkCounts('located', { open: 4, loaded: 6, pending: 0 })
		await closeInfo()
		assert.deepEqual(
			report.requests,
			initialReads,
			'opening, navigating and closing the section add no task requests',
		)

		stage = 'filter the first page of loaded cards'
		await click(station(firstId))
		await expect(station(firstId)).toHaveAttribute('aria-current', 'true')
		const filter = button(page, 'Filter')
		await click((await filter.isVisible()) ? filter : button(page, 'Search and filter tasks'))
		const filterDialog = page.getByRole('dialog')
		await filterDialog.getByRole('searchbox', { name: 'Search loaded tasks', exact: true }).fill('Marker')
		await click(button(filterDialog, 'Confirm'))
		await openInfo()
		await expand()
		await expect(section).toContainText('Loaded task filter')
		const matches = firstTasks.filter((task) => task.title.startsWith('Marker'))
		assert.ok(matches.length < 25 && matches.some((task) => task.done) && matches.some((task) => !task.done))
		await checkCounts('filtered', counts(matches, 12))
		await screenshot('filtered')
		await closeInfo()
		await click(button(page, 'Clear filters'))
		await expect(button(page, 'Clear filters')).toBeHidden()
		assert.deepEqual(report.requests, initialReads, 'loaded-card search does not request another server page')

		stage = 'read the next page through the real board'
		const [next] = await Promise.all([
			page.waitForResponse((result) => {
				const url = new URL(result.url())
				return url.pathname === viewPath + '/tasks' && url.searchParams.get('page') === '2'
			}),
			click(button(lane(firstId), 'Load more')),
		])
		assert.equal(next.status(), 200)
		assert.deepEqual(taskState((await next.json()).items), taskState(secondPage.get(firstId).tasks))
		await expect(button(lane(firstId), 'Load more')).toBeHidden()
		await openInfo()
		await expand()
		await checkCounts('whole-column', { open: 28, loaded: 37, pending: 0 })
		await expect(section).not.toContainText('Loaded task filter')
		await expect(section).not.toContainText('Dashed marks identify columns with incomplete data.')
		await screenshot('complete')
		await closeInfo()
		assert.deepEqual(report.requests.slice(initialReads.length), [['tasks', '2']])

		stage = 'screenshot privacy and restoration'
		let mask = button(page, 'Mask for screenshot')
		if (!(await mask.isVisible())) {
			await click(button(page, 'Display settings'))
			mask = button(page.getByRole('dialog'), 'Mask for screenshot')
		}
		await click(mask)
		const preview = page.getByRole('dialog', { name: 'Private screenshot preview', exact: true })
		await expect(preview).toBeVisible()
		await expect(page.locator(selector)).toHaveCount(0)
		await expect(preview).not.toContainText(project.title)
		for (const { title } of lanes) await expect(preview).not.toContainText(title)
		await expect(preview).not.toContainText('Open (loaded)')
		await expect(preview).not.toContainText('Project terrain section')
		assert.deepEqual(report.requests.slice(initialReads.length), [['tasks', '2']])
		await preview.screenshot({ path: join(output, width + '-private.png') })
		await Promise.all([
			page.waitForResponse(
				(response) => new URL(response.url()).pathname === bucketsPath && response.status() === 200,
			),
			click(button(preview, 'Restore real content')),
		])
		await expect(preview).toBeHidden()
		await openInfo()
		await expand()
		await checkCounts('restored', { open: 28, loaded: 37, pending: 0 })
		await closeInfo()

		stage = 'read back persisted tasks'
		const persistedFirst = byLane((await read(response.url())).items)
		const persistedSecond = byLane((await read(secondURL.href)).items)
		for (const { id } of lanes) {
			assert.deepEqual(
				taskState([...(persistedFirst.get(id).tasks ?? []), ...(persistedSecond.get(id)?.tasks ?? [])]),
				taskState(allTasks(id)),
			)
		}
		assert.equal(navigationCount, 1)
		assert.deepEqual(report.requests.slice(initialReads.length), [
			['tasks', '2'],
			['buckets', '1'],
			['tasks', '2'],
		])
		assert.deepEqual(problems, [])
		stage = 'passed'
		console.log(
			width,
			'PASS project terrain with exact scope counts, pagination, column location and privacy',
		)
	} catch (error) {
		console.error(width, stage, JSON.stringify({ requests: report.requests, problems }))
		await page.screenshot({ path: join(output, width + '-failed.png') }).catch(() => undefined)
		throw error
	} finally {
		writeFileSync(
			join(output, width + '-summary.json'),
			JSON.stringify({ ...report, stage, problems }, null, 2),
		)
		await context.close()
	}
}

try {
	for (const width of widths) await exercise(width)
} finally {
	await browser.close()
}
