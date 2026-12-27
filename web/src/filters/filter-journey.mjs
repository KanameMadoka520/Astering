import { chromium, webkit, firefox, expect } from '@playwright/test'
import { readFileSync } from 'node:fs'
import assert from 'node:assert/strict'
// Run against a fresh loopback clone per engine as described in FILTER-CHECKS.md.
// The launcher provides only a synthetic login and the local output directory.
const { base, password, engine, folder } = JSON.parse(readFileSync(0, 'utf-8'))
assert.ok(/^http:\/\/127\.0\.0\.1:\d+$/.test(base) && password && folder)
assert.ok(['chromium', 'webkit', 'firefox'].includes(engine))
const browser = await { chromium, webkit, firefox }[engine].launch({
	executablePath: engine === 'webkit' ? process.env.BROWSER_PATH : undefined,
})
const seed = await browser.newContext()
async function login(ctx) {
	const r = await ctx.request.post(base + '/api/v2/login', { data: { username: 'mapper', password } })
	assert.equal(r.status(), 200)
	return (await r.json()).token
}
const token = await login(seed)
const api = async (path, data, method = 'POST', code = 201) => {
	const response = await seed.request.fetch(base + '/api/v2' + path, {
		method,
		headers: { Authorization: 'Bearer ' + token },
		data,
	})
	assert.equal(response.status(), code, path + ' ' + response.status())
	return response.json()
}
const project = await api('/projects', { title: '南岭联合监测站 · 长期观测和巡护路线' })
for (const title of ['高山溪流生态取样与植被复核', '巡护路线交接', '区域测绘和标本留档'])
	await api('/projects/' + project.id + '/tasks', { title })
async function run(width, height, english = false) {
	const touch = width < 600 || height < 500
	const context = await browser.newContext({
		// Network interception must see the real PATCH on every engine.
		serviceWorkers: 'block',
		locale: english ? 'en-US' : 'zh-CN',
		hasTouch: touch,
		isMobile: touch && engine !== 'firefox',
		viewport: { width, height },
	})
	await login(context)
	const page = await context.newPage()
	page.setDefaultTimeout(10000)
	const title = english ? 'South Ridge · survey ' + width : '南岭联合监测站 · 巡护复核 ' + width
	const rule = 'project_id = ' + project.id
	const fields = {
		title,
		description: '',
		is_favorite: false,
		filters: { filter: rule, s: '', sort_by: [], order_by: [], filter_include_nulls: false },
	}
	const { id } = await api('/filters', fields)
	const projectURL = '/projects/' + (-1 - id)
	const edit = base + projectURL + '/settings/edit'
	const path = '/api/v2/filters/' + id
	const failures = [],
		patches = [],
		gets = []
	// WebKit can report a revalidation as 200 in the automation protocol.
	// Check the HTTP status the application actually receives from fetch.
	await page.addInitScript((target) => {
		const nativeFetch = window.fetch.bind(window)
		window.savedFilterStatuses = []
		window.fetch = async (input, init) => {
			const response = await nativeFetch(input, init)
			const method = init?.method ?? input?.method
			if (method === 'PATCH' && new URL(response.url).pathname === target)
				window.savedFilterStatuses.push(response.status)
			return response
		}
	}, path)
	await page.route('**/*', (route) =>
		new URL(route.request().url()).origin === base ? route.continue() : route.abort(),
	)
	page.on('pageerror', (err) => failures.push(err.name))
	page.on('response', (r) => {
		const name = new URL(r.url()).pathname
		if (name === path && r.request().method() === 'PATCH') patches.push(r.status())
		if (r.request().method() === 'GET') gets.push(name)
		if (r.status() >= 400 && name !== '/api/v2/user/token/refresh') failures.push([r.status(), name])
	})
	const save = page.locator('.filter-paper button[type=submit]')
	const name = page.locator('input[name=name]')
	const term = page.locator('input[name=term]')
	const form = page.locator('.filter-paper form')
	const summary = page.locator('.filter-paper summary')
	const footer = page.locator('.filter-paper footer')
	const preview = page.locator('.filter-grid aside h2')
	const step = async (label) => {
		await page.evaluate(() => document.fonts.ready)
		const stats = await page.evaluate(() => {
			const areas = [
				...document.querySelectorAll(
					'body,.filter-bay,.filter-paper,fieldset,.filter-line,.filter-paper footer,.filter-grid,summary',
				),
			]
			const footer = document.querySelector('.filter-paper footer')?.getBoundingClientRect()
			return {
				overflow: Math.max(...areas.map((x) => x.scrollWidth - x.clientWidth)),
				bottom: footer && Math.round(footer.bottom),
				footer: footer && Math.round(footer.height),
			}
		})
		console.log(engine, width, height, english ? 'en' : 'zh', label, stats)
		await page.screenshot({
			path: folder + '/' + width + '-' + height + '-' + (english ? 'en' : 'zh') + '-' + label + '.png',
		})
		assert(stats.overflow <= 1)
	}
	await page.goto(edit)
	await expect(name).toHaveValue(title)
	await expect(preview).toContainText('3')
	await step('open')
	await expect(save).toBeDisabled()
	const status = footer.locator('output')
	await expect(status).toHaveText(english ? 'No edits' : '未修改')
	const editorAssets = () => gets.filter((p) => /\/Editor-.*\.(js|css)$/.test(p))
	assert.equal(editorAssets().length, 0)
	await name.fill(' ' + title + ' ')
	await name.press('Enter')
	await form.evaluate((el) => el.requestSubmit())
	await expect(save).toBeDisabled()
	await name.fill(title + 'x')
	await expect(save).toBeEnabled()
	await name.fill(title)
	await term.fill('  ')
	await expect(save).toBeDisabled()
	await term.fill('')
	assert.deepEqual(patches, [])
	await name.fill('界'.repeat(251))
	await expect(name).toHaveAttribute('aria-invalid', 'true')
	await expect(save).toBeDisabled()
	await name.fill('🌠'.repeat(250))
	await expect(save).toBeEnabled()
	await name.fill(title)
	await summary.click()
	await page.locator('.filter-paper details > button').click()
	const sort = page.locator('details .filter-sort')
	const select = sort.locator('select').first()
	await select.selectOption('title')
	await sort.locator('select').last().selectOption('desc')
	await page.locator('summary').evaluate((e) => e.scrollIntoView({ block: 'start' }))
	const ys = await sort.locator('button,select').evaluateAll((nodes) =>
		nodes.map((el) => {
			const r = el.getBoundingClientRect()
			return r.top + r.height / 2
		}),
	)
	assert.equal(ys.length, 3)
	assert(Math.max(...ys) - Math.min(...ys) < 1, String(ys))
	await expect(page.locator('.ProseMirror').first()).toBeVisible()
	assert(editorAssets().length > 0)
	await expect.poll(() => gets.filter((p) => p === '/api/v2/tasks').length).toBeGreaterThan(1)
	await step('sorting')
	await sort.locator('button').click()
	await expect(save).toBeDisabled()
	await expect(summary.locator('..')).toHaveAttribute('open', '')
	await summary.click()
	await name.fill(title + ' v2')
	await expect(status).toHaveText(english ? 'Unsaved' : '未保存')
	await expect(save).toBeEnabled()
	await step('dirty')
	const mismatch = width === 320 && !english
	const equivalent = width === 390 && !english
	const interrupted = width === 640
	const delay = width === 1366
	let release
	if (mismatch || equivalent || interrupted) {
		// A normal submit skips unchanged drafts. Replace only this request's
		// operations with a test-only patch so the real server returns 304.
		if (equivalent) await api('/filters/' + id, { title: title + ' v2' }, 'PATCH', 200)
		await page.route(
			base + path,
			(route) => {
				if (route.request().method() === 'PATCH')
					return route.continue({
						postData: JSON.stringify([
							{ op: 'test', path: '/title', value: equivalent ? title + ' v2' : title },
						]),
					})
				return interrupted ? route.abort('connectionfailed') : route.continue()
			},
			{ times: interrupted ? 2 : 1 },
		)
	} else if (delay) {
		const gate = new Promise((resolve) => {
			release = resolve
		})
		await page.route(
			base + path,
			async (route) => {
				await gate
				return route.continue()
			},
			{ times: 1 },
		)
	}
	const sent = []
	page.on('request', (req) => {
		if (new URL(req.url()).pathname === path && req.method() === 'PATCH')
			sent.push(req.postDataJSON().map((op) => op.path))
	})
	const reads = () => gets.filter((p) => p === path).length
	const prior = reads()
	await save.click()
	if (delay) {
		try {
			await expect(footer).toHaveAttribute('aria-busy', 'true')
			await expect(save).toBeDisabled()
			await expect(name).toBeDisabled()
			await form.evaluate((el) => el.requestSubmit())
			await step('pending')
		} finally {
			release()
		}
	}
	if (interrupted) {
		await expect(footer.getByRole('alert')).toContainText('网络')
		await expect(name).toHaveValue(title + ' v2')
		assert.equal(page.url(), edit)
		await step('offline')
		await save.click()
	}
	if (mismatch) {
		await expect(footer.getByRole('alert')).toContainText('其他页面')
		await expect(name).toHaveValue(title + ' v2')
		await expect(save).toBeEnabled()
		assert.equal(page.url(), edit)
		assert(reads() > prior)
		await step('conflict')
		await save.click()
	}
	await expect(page.locator('.filter-belt')).toBeVisible()
	if (equivalent) assert(reads() > prior)
	const actual = await page.evaluate(() => window.savedFilterStatuses)
	if (engine !== 'webkit') assert.deepEqual(actual, patches)
	else console.log('WebKit fetch and automation', actual, patches)
	assert.deepEqual(actual, mismatch || interrupted ? [304, 200] : equivalent ? [304] : [200])
	assert.equal(sent.length, patches.length)
	for (const ops of sent) assert.deepEqual(ops, ['/updated', '/title'])
	const readBack = await api('/filters/' + id, undefined, 'GET', 200)
	assert.equal(readBack.title, title + ' v2')
	assert.deepEqual(readBack.filters, fields.filters)
	await page.locator('.filter-belt button').last().click()
	await expect(name).toHaveValue(title + ' v2')
	await expect(save).toBeDisabled()
	await expect(footer.getByRole('alert')).toHaveCount(0)
	await step('reopen')
	await footer.locator('button').first().click()
	await expect(page.locator('.filter-find')).toBeVisible()
	const row = page.locator('.filter-paper article').filter({ hasText: title + ' v2' })
	await row.locator('button').last().click()
	await expect(save).toBeEnabled()
	await save.click()
	await expect(page.locator('.filter-find')).toBeVisible()
	await expect(row).toHaveCount(0)
	assert.deepEqual(failures, [])
	console.log('PASS', engine, width, height, english ? 'en' : 'zh', actual)
	await context.close()
}
try {
	for (const [w, h] of [
		[320, 680],
		[390, 844],
		[1366, 720],
		[640, 320],
	])
		await run(w, h)
	await api('/user/settings/general', { language: 'en' }, 'PATCH', 200)
	await run(320, 680, true)
} finally {
	await browser.close()
}
