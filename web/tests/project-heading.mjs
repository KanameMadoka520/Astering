import assert from 'node:assert/strict'
import { join } from 'node:path'
import { actor, button, expect, visit, witness } from './history-journey-fixture.mjs'

const output = process.env.HISTORY_EVIDENCE
const origin = process.env.LAB_ORIGIN
const observe = process.env.IDENTITY_OBSERVE === '1'
const task = 'Read the first calibration task'
const date = new Date(Date.now() + 2 * 3600000).toISOString()
const baseTitle = 'Coastal Survey Operations Archive'
const viewports = [
	{ width: 320, height: 640, language: 'zh-CN' },
	{ width: 390, height: 844, language: 'en' },
	{ width: 1366, height: 900, language: 'en' },
]
let currentPage

async function seed(owner) {
	const result = []
	for (const [direction, identifier] of [
		['West', 'COAST-WEST'],
		['East', 'COAST-EAST'],
		['North', ''],
		['East station', '海岸测绘工程站点东站'],
	]) {
		const project = await owner.json('/projects', { title: baseTitle + ' · ' + direction, identifier })
		const path = '/projects/' + project.id
		if (direction !== 'East station') await owner.json(path + '/tasks', { title: task, due_date: date })
		const data = await owner.json(path)
		const view = (kind) => path + '/' + data.views.find((candidate) => candidate.view_kind === kind).id
		result.push({
			title: project.title,
			code: identifier || '#' + project.id,
			path,
			board: view('kanban'),
			list: view('list'),
		})
	}
	await owner.json(result[1].path + '/users', { username: 'editor', permission: 0 })
	return result
}

async function capture(page, name, selector) {
	const layout = await page
		.locator(selector)
		.first()
		.evaluate(async (element) => {
			await document.fonts.ready
			const rect = element.getBoundingClientRect()
			return {
				top: Math.round(rect.top),
				height: Math.round(rect.height),
				extra: document.documentElement.scrollWidth - innerWidth,
			}
		})
	assert(layout.extra <= 1, name + ' overflow')
	console.log(name, JSON.stringify(layout))
	await page.screenshot({ path: join(output, name + '.png'), animations: 'disabled' })
}

const projectHeading = (page, source) =>
	page.getByRole('heading', { level: 1, name: source.title, exact: true })

async function identity(page, source, selector, name, readOnly = false) {
	const heading = projectHeading(page, source)
	await visit(page, source[selector], heading)
	const title = observe ? heading.locator('button > span') : heading.locator('.ba-project-label')
	const size = await title.evaluate((node) => ({ visible: node.clientWidth, text: node.scrollWidth }))
	console.log(name, 'title pixels', size.visible, size.text)
	if (observe) {
		await expect(heading.locator('.ba-project-code')).toHaveCount(0)
	} else {
		const code = heading.locator('.ba-project-code')
		await expect(code).toHaveText(source.code)
		assert(
			await code.evaluate((node) => {
				const rect = node.getBoundingClientRect()
				return (
					rect.width > 0 &&
					node.scrollWidth <= node.clientWidth + 1 &&
					rect.left >= 0 &&
					rect.right <= innerWidth
				)
			}),
			name + ' project code clipped',
		)
		await expect(heading.locator('button')).toHaveAccessibleDescription(
			readOnly ? source.code + ' Read only' : source.code,
		)
	}
	return heading.locator('button')
}

async function projectInfo(page, source, trigger, touch) {
	if (touch) await trigger.tap()
	else await trigger.press('Enter')
	const dialog = page
		.getByRole('dialog')
		.filter({ has: page.getByRole('heading', { name: source.title, exact: true }) })
	await expect(dialog).toBeVisible()
	await page.keyboard.press('Escape')
	await expect(dialog).not.toBeVisible()
	await expect(trigger).toBeFocused()
}

async function privacy(page, person, source, language, name) {
	const zh = language === 'zh-CN'
	const mask = button(page, zh ? '截图脱敏' : 'Mask for screenshot')
	if (!(await mask.isVisible())) await button(page, zh ? '显示设置' : 'Display settings').press('Enter')
	await mask.press('Enter')
	const exit = button(page, zh ? '退出脱敏' : 'Exit privacy mode')
	await expect(exit).toBeVisible()
	await expect(page).toHaveTitle('Astering')
	await expect(page.locator('.ba-header .ba-project-code')).toHaveCount(0)
	const privateLabel = await page.locator('.ba-header .ba-project').evaluate((node) => node.outerHTML)
	assert(!privateLabel.includes(source.code) && !privateLabel.includes(source.title))
	const cdp = await person.context.newCDPSession(page)
	try {
		const { nodes } = await cdp.send('Accessibility.getFullAXTree')
		const visibleContent = nodes.flatMap(({ ignored, name, description, value }) =>
			ignored ? [] : [name?.value, description?.value, value?.value],
		)
		assert(
			!visibleContent.some(
				(value) => typeof value === 'string' && (value.includes(source.code) || value.includes(source.title)),
			),
		)
	} finally {
		await cdp.detach()
	}
	await capture(page, name, '.ba-header')
	await exit.press('Enter')
	await expect(exit).not.toBeVisible()
	await expect(page.locator('.ba-header .ba-project-code')).toHaveText(source.code)
}

async function createFirst(person, source, width) {
	const { page } = person
	const add = page.locator('.ba-header .ba-primary')
	const box = await add.boundingBox()
	assert(
		box && box.width >= 44 && box.y + box.height <= (width < 700 ? 100 : 110),
		'The primary action moved below the first toolbar',
	)
	const title = 'Board identity confirmation ' + width
	const isCreation = (request) =>
		request.method() === 'POST' && request.url() === origin + '/api/v2' + source.path + '/tasks'
	const writes = []
	const record = (request) => {
		if (isCreation(request)) writes.push(request)
	}
	page.on('request', record)
	try {
		const pending = page.waitForResponse((response) => isCreation(response.request()))
		void pending.catch(() => {})
		if (width < 700) await add.tap()
		else await add.press('Enter')
		const field = page.locator('textarea.ba-field:visible')
		await expect(field).toBeFocused()
		await field.fill(title)
		await field.press('Enter')
		const response = await pending
		assert.equal(response.status(), 201)
		const saved = await response.json()
		const stored = await person.json('/tasks/' + saved.id)
		assert.equal(stored.title, title)
		assert.equal('/projects/' + stored.project_id, source.path)
		assert.equal(writes.length, 1)
	} finally {
		page.off('request', record)
	}
}

async function review(person, sources, viewport) {
	const { page } = person
	const { height, width, language } = viewport
	const prefix = String(width)
	currentPage = page
	await page.setViewportSize({ width, height })
	await visit(page, '/', page.locator('.desk'))
	await expect(page.locator('.desk .agenda .next').first()).toBeVisible()
	await capture(page, prefix + '-dashboard', '.desk .agenda')
	await visit(page, sources[0].path + '/info', page.locator('.entry h1'))
	await capture(page, prefix + '-project', '.entry h1')
	for (const [index, source] of sources.slice(0, 3).entries()) {
		const path = index === 2 ? 'list' : 'board'
		const name = prefix + '-' + path + '-' + index
		const trigger = await identity(page, source, path, name)
		await capture(page, name, '.ba-header')
		if (!index) await projectInfo(page, source, trigger, width < 700)
		if (!observe && !index) {
			await page.emulateMedia({ forcedColors: 'active' })
			const code = trigger.locator('.ba-project-code')
			assert(
				await code.evaluate((node) => {
					const style = getComputedStyle(node)
					return style.borderInlineStartStyle === 'solid' && style.borderInlineStartColor === style.color
				}),
			)
			await capture(page, prefix + '-board-forced', '.ba-header')
			await page.emulateMedia({ forcedColors: 'none' })
			await privacy(page, person, source, language, prefix + '-board-private')
			await createFirst(person, source, width)
		}
		if (!observe && index === 2) await privacy(page, person, source, language, prefix + '-list-private')
	}
	await visit(page, '/calendar?view=week&date=' + date.slice(0, 10), page.locator('.cal-controls'))
	await expect(page.locator('button.heading').first()).toBeVisible()
	await capture(page, prefix + '-calendar', '.cal-controls')
	if (!observe && width === 390) {
		await page.setViewportSize({ width: 667, height: 320 })
		const trigger = await identity(page, sources[0], 'board', 'landscape')
		await capture(page, '667-landscape-board', '.ba-header')
		await projectInfo(page, sources[0], trigger, true)
	}
	if (!observe && width === 320) {
		await visit(page, sources[2].board, projectHeading(page, sources[2]))
		await page.evaluate(() => {
			document.documentElement.style.fontSize = '32px'
		})
		const trigger = projectHeading(page, sources[2]).locator('button')
		const code = trigger.locator('.ba-project-code')
		await expect(code).toHaveText(sources[2].code)
		assert(await code.evaluate((node) => node.scrollWidth <= node.clientWidth + 1))
		await expect(page.locator('.ba-header .ba-primary')).toBeInViewport()
		await expect(page.getByRole('button', { name: task, exact: true })).toBeInViewport()
		await capture(page, '320-large-type-board', '.ba-header')
		await projectInfo(page, sources[2], trigger, true)
		await identity(page, sources[3], 'board', '320-chinese-code')
		await expect(page.locator('.ba-track .lane .empty').first()).toBeVisible()
		await capture(page, '320-chinese-code', '.ba-header')
	}
}

await witness(async () => {
	try {
		const owner = await actor('reader')
		const sources = await seed(owner)
		await owner.context.close()
		for (const viewport of viewports) {
			const person = await actor('reader', viewport)
			await review(person, sources, viewport)
			await person.context.close()
		}
		for (const width of observe ? [] : [320, 390]) {
			const member = await actor('editor', { width })
			currentPage = member.page
			const trigger = await identity(member.page, sources[1], 'board', width + '-member', true)
			await expect(member.page.locator('.ba-header .ba-access')).toBeVisible()
			await expect(member.page.locator('.ba-header .ba-primary')).toHaveCount(0)
			await capture(member.page, width + '-shared-read-only', '.ba-header')
			await projectInfo(member.page, sources[1], trigger, true)
			await member.context.close()
		}
		console.log(observe ? 'Original first screens captured' : 'Project identity and primary actions passed')
	} catch (error) {
		await currentPage?.screenshot({ path: join(output, 'failure.png') }).catch(() => undefined)
		console.error(error.message)
		throw error
	}
})
