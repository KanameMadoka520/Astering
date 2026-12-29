import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { chromium, expect } from '@playwright/test'

const { base, password, before, widths, output, project, view, lanes, parent, nested, privateTitle, sample } =
	JSON.parse(readFileSync(0, 'utf8'))
assert.match(base, /^http:\/\/127\.0\.0\.1:[1-9]\d+$/)
assert(!process.env.DATABASE_URL)
const browser = await chromium.launch({ executablePath: process.env.BROWSER_PATH })

async function exercise(width) {
	const touch = width === 390
	const context = await browser.newContext({
		locale: 'en-US', isMobile: touch, hasTouch: touch, viewport: { width, height: touch ? 844 : 900 },
		reducedMotion: 'reduce', serviceWorkers: 'block',
	})
	const violations = []
	const report = { width, before, stages: {} }
	let stage = 'login'
	const page = await context.newPage()
	page.setDefaultTimeout(10000)
	const click = (locator) => touch ? locator.tap() : locator.click()
	const button = (root, name) => root.getByRole('button', { name, exact: true })
	const lane = (id) => page.locator(`section[data-lane="${id}"]`)
	const root = (id) => lane(id).locator(`[data-card="${parent.id}"]`)
	const reference = (id) => lane(id).locator('article.context').filter({ hasText: parent.title })
	const station = (id) => page.locator(`[data-station="${id}"]`)
	async function selectLane(id) {
		await station(id).press('Enter')
		await expect(station(id)).toHaveAttribute('aria-current', 'true')
	}
	async function progress(card, local, total) {
		await expect(card).toBeVisible()
		await expect(card.locator('.progress')).toContainText('Loaded direct subtasks')
		await expect(card.locator('.progress')).toContainText(`In column ${local}`)
		await expect(card.locator('.progress')).toContainText(`Across board ${total}`)
		report.stages[stage] = { local, total }
	}
	async function actorRead(path, token) {
		const result = await context.request.get(base + '/api/v2' + path, { headers: { Authorization: `Bearer ${token}` } })
		assert.equal(result.status(), 200)
		return result.json()
	}
	try {
		const login = await context.request.post(base + '/api/v2/login', { data: { username: 'editor', password } })
		assert.equal(login.status(), 200)
		const { token } = await login.json()
		const original = await actorRead(`/tasks/${parent.id}`, token)
		const children = original.related_tasks.subtask.map(({ id, done }) => [id, done])
		assert.equal(children.length, 100)
		assert.equal(children.filter(([, done]) => done).length, 22)
		await page.route('**/*', (route) => {
			const request = route.request()
			const url = new URL(request.url())
			if (['blob:', 'data:'].includes(url.protocol)) return route.continue()
			if (url.origin === base && (['GET', 'HEAD'].includes(request.method()) ||
				(request.method() === 'POST' && url.pathname === '/api/v2/user/token/refresh'))) return route.continue()
			violations.push([request.method(), url.origin === base ? url.pathname : 'external'])
			return route.abort()
		})
		page.on('pageerror', (error) => violations.push(['pageerror', error.name]))
		stage = 'initial board'
		await page.goto(base + `/projects/${project.id}/${view}`)
		await expect(page.getByRole('heading', { level: 1, name: project.title, exact: true })).toBeVisible()
		const groups = button(page, 'Groups')
		const show = button(page, 'Display settings')
		if (await groups.isVisible()) await click(groups)
		else {
			await click(show)
			const display = page.getByRole('dialog', { name: 'Display settings', exact: true })
			await click(display.getByRole('checkbox', { name: 'Group by parent', exact: true }))
			await click(button(display, 'Close'))
		}
		const draft = lane(lanes.draft)
		const draftReference = reference(lanes.draft)
		await expect(draftReference).toBeVisible()
		await expect(root(lanes.draft)).toHaveCount(0)
		await expect(page.getByText(privateTitle, { exact: true })).toHaveCount(0)
		stage = 'partial Draft'
		if (before) {
			await expect(draftReference).toContainText('Progress unknown')
			await expect(draftReference).toContainText('In column 0/25')
		} else await progress(draftReference, '0/25', '22/95')
		await page.screenshot({ path: join(output, `${width}-partial.png`) })
		await button(draftReference, 'Collapse ' + parent.title).press('Enter')
		await expect(draft.locator('[data-card]')).toHaveCount(0)
		await click(button(draft, 'Load more'))
		const parentCard = root(lanes.draft)
		await expect(parentCard).toBeVisible()
		await expect(button(parentCard, 'Expand ' + parent.title)).toHaveAttribute('aria-expanded', 'false')
		await expect(draft.locator('[data-card]')).toHaveCount(1)
		stage = 'full Draft'
		if (before) {
			await expect(parentCard).toContainText('Direct subtasks 22/100')
			await expect(parentCard).toContainText('In column 0/31')
			report.stages = { partial: ['Progress unknown', '0/25'], full: ['22/100', '0/31'] }
			return
		}
		await progress(parentCard, '0/30', '22/100')
		for (const [name, local] of [['review', '0/24'], ['verify', '0/24'], ['published', '22/22']]) {
			stage = name
			await selectLane(lanes[name])
			await progress(reference(lanes[name]), local, '22/100')
			await expect(lane(lanes[name]).locator('[data-move]')).toHaveCount(0)
		}
		stage = 'focus and locate parent'
		await button(reference(lanes.published), 'Focus this family').press('Enter')
		const family = page.locator('.ba-banner').filter({ has: button(page, parent.title) })
		await expect(family.getByRole('heading')).toBeFocused()
		await expect(family).toContainText('102 of 102 loaded cards shown')
		await button(family, parent.title).press('Enter')
		await expect(page.getByRole('dialog', { name: 'Task details', exact: true })).toBeVisible()
		await page.keyboard.press('Escape')
		await expect(button(family, parent.title)).toBeFocused()
		await button(family, 'Show all tasks').press('Enter')
		await selectLane(lanes.draft)
		await progress(parentCard, '0/30', '22/100')
		stage = 'filter Draft'
		const filterButton = button(page, 'Filter')
		await click(await filterButton.isVisible() ? filterButton : button(page, 'Search and filter tasks'))
		const filter = page.getByRole('dialog')
		await filter.getByRole('searchbox', { name: 'Search loaded tasks', exact: true }).fill('Relay')
		await click(button(filter, 'Confirm'))
		await progress(parentCard, '0/3', '3/10')
		stage = 'filter Published'
		await selectLane(lanes.published)
		await progress(reference(lanes.published), '3/3', '3/10')
		await page.screenshot({ path: join(output, `${width}-filtered.png`) })
		await click(button(page, 'Clear filters'))
		stage = 'cleared filter'
		await progress(reference(lanes.published), '22/22', '22/100')
		stage = 'privacy'
		let mask = button(page, 'Mask for screenshot')
		if (!await mask.isVisible()) {
			await click(show)
			mask = button(page.getByRole('dialog'), 'Mask for screenshot')
		}
		await click(mask)
		const preview = page.getByRole('dialog', { name: 'Private screenshot preview', exact: true })
		await expect(preview).toBeVisible()
		await expect(page).toHaveTitle('Astering')
		const subjects = [project.title, parent.title, nested.title, privateTitle, sample, 'Loaded direct subtasks', '22/100']
		const cdp = await context.newCDPSession(page)
		const { nodes } = await cdp.send('Accessibility.getFullAXTree')
		const exposes = (text) => subjects.some((subject) => (text ?? '').includes(subject))
		assert(!nodes.some((node) => [node.name?.value, node.description?.value, node.value?.value]
			.some((value) => typeof value === 'string' && exposes(value))))
		const board = page.locator('[data-board]')
		assert(!exposes(await board.textContent()))
		const attributes = await board.locator('[title], [aria-label], [aria-description], [alt]').evaluateAll((nodes) =>
			nodes.flatMap((node) => ['title', 'aria-label', 'aria-description', 'alt'].map((name) => node.getAttribute(name))))
		assert(!attributes.some(exposes))
		await page.screenshot({ path: join(output, `${width}-private.png`) })
		await click(button(preview, 'Restore real content'))
		await expect(preview).toBeHidden()
		await selectLane(lanes.draft)
		await progress(parentCard, '0/30', '22/100')
		assert.deepEqual((await actorRead(`/tasks/${parent.id}`, token)).related_tasks.subtask.map(({ id, done }) => [id, done]), children)
		if (touch) {
			stage = 'landscape stations'
			await page.setViewportSize({ width: 844, height: 390 })
			await selectLane(lanes.draft)
			await expect.poll(() => page.locator('[data-track]').evaluate((track) => {
				const bounds = track.getBoundingClientRect()
				return [...track.querySelectorAll('section[data-lane]')].filter((column) => {
					const rect = column.getBoundingClientRect()
					return rect.left + 2 >= bounds.left && rect.right - 2 <= bounds.right
				}).length
			})).toBeGreaterThanOrEqual(2)
			await station(lanes.draft).press('ArrowRight')
			await expect(station(lanes.review)).toBeFocused()
			await expect(station(lanes.review)).toHaveAttribute('aria-current', 'true')
			await page.screenshot({ path: join(output, '844-landscape.png') })
		}
		report.reader = { direct: children.length, completed: 22, readOnly: true, redacted: true }
	} catch (error) {
		console.error(width, stage, (await page.locator('[data-board]').textContent().catch(() => '') || '').slice(0, 1000))
		await page.screenshot({ path: join(output, `${width}-failed.png`) }).catch(() => undefined)
		throw error
	} finally {
		await context.close()
		assert.deepEqual(violations, [])
		writeFileSync(join(output, `${width}-summary.json`), JSON.stringify(report, null, 2))
	}
}

try {
	for (const width of widths) {
		await exercise(width)
		console.log(width, before ? 'old mixed scopes reproduced' : '100 direct subtasks, column and board scopes, reader, focus and privacy PASS')
	}
} finally {
	await browser.close()
}
