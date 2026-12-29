import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { chromium, expect, firefox, webkit } from '@playwright/test'

const { origin, password, output, record } = JSON.parse(readFileSync(0, 'utf8'))
const engine = process.env.ENGINE
assert.match(origin, /^http:\/\/127\.0\.0\.1:[1-9]\d+$/)
assert(!process.env.DATABASE_URL)
const browser = await { chromium, firefox, webkit }[engine].launch({
	executablePath: process.env.BROWSER_PATH,
})
const results = []
const issues = []
const start = '2026-11-02'
const target = '2026-11-19'

async function login(context, language) {
	const signed = await context.request.post(origin + '/api/v2/login', {
		data: { username: 'reader', password },
	})
	assert.equal(signed.status(), 200)
	const { token } = await signed.json()
	async function api(path, data, method = 'POST', statuses = [201]) {
		const reply = await context.request.fetch(origin + '/api/v2' + path, {
			method,
			data,
			headers: { authorization: 'Bearer ' + token },
			maxRedirects: 0,
		})
		assert(statuses.includes(reply.status()), path + ' · ' + reply.status())
		if (reply.status() !== 304) return reply.json()
	}
	await api(
		'/user/settings/general',
		{ timezone: 'Asia/Shanghai', language, week_start: 1 },
		'PATCH',
		[200, 304],
	)
	return api
}

async function seed() {
	const context = await browser.newContext()
	try {
		const api = await login(context, 'en')
		const project = await api('/projects', { title: 'Calendar toolbar field inspection' })
		const other = await api('/projects', { title: 'Archive equipment' })
		for (const [which, day, title] of [
			[project, start, 'First morning round'],
			[project, target, 'Target afternoon check'],
			[other, target, 'Read equipment thermometer'],
		])
			await api(`/projects/${which.id}/tasks`, {
				title,
				start_date: `${day}T01:00:00Z`,
				end_date: `${day}T02:00:00Z`,
			})
		return { project, other }
	} finally {
		await context.close()
	}
}

function observe(name, criterion, measurements) {
	if (!criterion) issues.push({ name, measurements })
}

function modeOf(url) {
	const params = new URL(url).searchParams
	return params.get('view') === 'week' && ['3', '14'].includes(params.get('days'))
		? params.get('days')
		: params.get('view')
}

// Measure the same native control at its intrinsic width with the same fonts,
// text and platform affordances. Canvas text metrics alone miss the picker icons.
async function naturalWidth(control) {
	return control.evaluate((node) => {
		const bounds = node.getBoundingClientRect()
		const proxy = node.cloneNode(true)
		proxy.value = node.value
		proxy.style.cssText =
			'position:fixed;inset:auto;visibility:hidden;width:max-content;min-width:0;max-width:none;flex:none;margin:0'
		node.parentElement.append(proxy)
		try {
			return {
				shown: bounds.width,
				required: proxy.getBoundingClientRect().width,
				left: bounds.left,
				right: bounds.right,
			}
		} finally {
			proxy.remove()
		}
	})
}

async function geometry(toolbar) {
	return toolbar.evaluate((root) => {
		const b = root.getBoundingClientRect()
		const viewport = root.parentElement.querySelector('.calendar-content').getBoundingClientRect()
		const controls = [...root.querySelectorAll('button, input, select')].filter(
			(node) => node.getClientRects().length,
		)
		const hit = controls.map((node) => {
			const r = node.getBoundingClientRect()
			const name = node.getAttribute('aria-label') || node.textContent.trim()
			return {
				name,
				width: r.width,
				height: r.height,
				x: r.x,
				y: r.y,
				inside: node.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)),
			}
		})
		return {
			height: b.height,
			top: b.top,
			contentHeight: viewport.height,
			hit,
			overflow: document.documentElement.scrollWidth - innerWidth,
		}
	})
}

async function journey(fixture, width, height, scale, language) {
	const zh = language === 'zh-CN'
	const tag = `${width}-${scale}-${language}`
	const context = await browser.newContext({
		viewport: { width, height },
		locale: language,
		hasTouch: true,
		timezoneId: 'Europe/Paris',
		reducedMotion: 'reduce',
		serviceWorkers: 'block',
	})
	const page = await context.newPage()
	const errors = []
	const writes = []
	page.on('pageerror', (error) => errors.push(error.name))
	page.on('request', (request) => {
		if (
			/^\/api\/v2\/(tasks|projects)(?:\/|$)/.test(new URL(request.url()).pathname) &&
			request.method() !== 'GET'
		)
			writes.push(request.method())
	})
	const screenshot = (name) =>
		page.screenshot({ path: join(output, tag + '-' + name + '.png'), animations: 'disabled' })
	try {
		await login(context, language)
		await page.goto(`${origin}/calendar?view=agenda&date=${start}&project=${fixture.project.id}`)
		await expect(page.getByText('First morning round', { exact: true })).toBeVisible()
		await page.evaluate(() => document.fonts.ready)
		await page.evaluate((scale) => (document.documentElement.style.fontSize = scale + '%'), scale)
		const toolbar = page.locator('.cal-controls')
		const modes = toolbar.getByRole('combobox', { name: zh ? '视图' : 'View', exact: true })
		const date = toolbar.getByLabel(zh ? '跳转日期' : 'Go to date', { exact: true })
		const next = toolbar.getByRole('button', { name: zh ? '下一段' : 'Next period' })
		const previous = toolbar.getByRole('button', { name: zh ? '上一段' : 'Previous period' })
		const filters = toolbar.getByRole('button', { name: zh ? '筛选' : 'Filters', exact: true })
		const controls = await geometry(toolbar)
		const modeSize = await naturalWidth(modes)
		const dateSize = await naturalWidth(date)
		const filterOverlap = await filters.evaluate((node) => {
			const icon = node.querySelector('svg').getBoundingClientRect()
			const count = node.querySelector('b').getBoundingClientRect()
			const width = Math.min(icon.right, count.right) - Math.max(icon.left, count.left)
			const height = Math.min(icon.bottom, count.bottom) - Math.max(icon.top, count.top)
			return Math.max(0, width) * Math.max(0, height)
		})
		const minimumContent = scale === 100 ? { 320: 542, 390: 646, 667: 173 }[width] : width >= 600 ? 100 : 400
		observe(tag + ' reduced reading area', controls.contentHeight >= minimumContent - 1, controls)
		observe(tag + ' mode clipped', modeSize.shown >= modeSize.required - 2, modeSize)
		observe(tag + ' date clipped', dateSize.shown >= dateSize.required - 2, dateSize)
		if (scale === 200) observe(tag + ' filter count covers icon', filterOverlap <= 1, { filterOverlap })
		observe(
			tag + ' tools overlap or extend outside',
			controls.overflow <= 0 && controls.hit.every((item) => item.inside && item.height >= 44),
			controls,
		)
		await screenshot('tools')
		results.push({ tag, controls, modeSize, dateSize, filterOverlap })
		if (record || scale === 100) return

		for (const [view, columns] of [
			['day', 1],
			['3', 3],
			['week', 7],
			['14', 14],
			['month', 0],
			['agenda', 0],
		]) {
			await modes.selectOption(view)
			await expect(page).toHaveURL((url) => modeOf(url) === view)
			await expect(modes).toHaveValue(view)
			if (columns)
				await expect(page.locator('.calendar-content .viewport [data-timeline-date]')).toHaveCount(columns)
			else
				await expect(
					page.locator(view === 'month' ? '.calendar-content.month .chart' : '.agenda-list'),
				).toBeVisible()
			if (view === '14') await screenshot('two-weeks')
		}
		await date.fill(target)
		await expect(page).toHaveURL((url) => url.searchParams.get('date') === target)
		await expect(date).toHaveValue(target)
		await expect(page.getByText('Target afternoon check', { exact: true })).toBeVisible()
		await next.press('Enter')
		await expect(date).toHaveValue('2026-12-03')
		await previous.press('Enter')
		await expect(date).toHaveValue(target)
		await filters.tap()
		const chooser = page.getByRole('combobox', { name: zh ? '按项目筛选' : 'Filter project', exact: true })
		await expect(chooser).toBeVisible()
		await chooser.selectOption(String(fixture.other.id))
		await expect(page).toHaveURL((url) => url.searchParams.get('project') === String(fixture.other.id))
		await expect(page.getByText('Read equipment thermometer', { exact: true })).toBeVisible()
		await expect(page.getByText('Target afternoon check', { exact: true })).toHaveCount(0)
		const filterDialog = page.getByRole('dialog', { name: zh ? '筛选' : 'Filters', exact: true })
		if (await filterDialog.isVisible())
			await filterDialog.getByRole('button', { name: zh ? '完成' : 'Done', exact: true }).tap()
		else await filters.tap()
		await expect(chooser).toHaveCount(0)
		const displayName = zh ? '显示设置' : 'Display settings'
		await toolbar.getByRole('button', { name: displayName, exact: true }).tap()
		const settings = page.getByRole('dialog', { name: displayName, exact: true })
		await expect(settings).toBeVisible()
		await page.keyboard.press('Escape')
		await expect(settings).toHaveCount(0)
		await screenshot('selected-date-and-project')
		assert.deepEqual(errors, [])
		assert.deepEqual(writes, [])
	} catch (error) {
		await screenshot('failure').catch(() => {})
		throw error
	} finally {
		await context.close()
	}
}

try {
	const fixture = await seed()
	for (const [width, height, scale, language] of [
		[320, 740, 100, 'en'],
		[390, 844, 100, 'zh-CN'],
		[667, 320, 100, 'en'],
		[320, 740, 200, 'en'],
		[390, 844, 200, 'zh-CN'],
		[667, 320, 200, 'en'],
		[844, 390, 200, 'zh-CN'],
	])
		await journey(fixture, width, height, scale, language)
	if (!record) assert.deepEqual(issues, [])
} finally {
	await writeFile(
		join(output, 'summary.json'),
		JSON.stringify({ engine, version: browser.version(), results, issues }, null, 2),
	)
	console.log(engine, results.length, 'toolbar scenarios,', issues.length, 'findings')
	await browser.close()
}
