/** .81's original duplicate event fixture vs. committed operations in the replacement. */
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { chromium, firefox, webkit, expect as baseExpect } from '@playwright/test'
const {
	LAB_ORIGIN: base,
	LAB_DATABASE: db,
	APP_EVIDENCE: folder,
	APP_VERSION: variant,
	SYNTHETIC_LAB_LOGIN: password,
	ENGINE: engine,
} = process.env
assert.ok(!process.env.DATABASE_URL && password && folder)
assert.match(db, /^rehearsal_[0-9a-f]{12}_b$/)
assert.match(base, /^http:\/\/127\.0\.0\.1:\d+$/)
assert.ok(['legacy', 'candidate'].includes(variant))
const legacy = variant === 'legacy'
const width = { chromium: 1366, firefox: 320, webkit: 390 }[engine]
const mobile = width < 500
const zh = engine !== 'firefox'
const expect = baseExpect.configure({ timeout: 10500 })
const browser = await { chromium, firefox, webkit }[engine].launch({
	executablePath: process.env.BROWSER_PATH,
})
const context = await browser.newContext({
	locale: zh ? 'zh-CN' : 'en',
	viewport: { width, height: width === 320 ? 568 : 844 },
	hasTouch: mobile,
	isMobile: engine === 'webkit',
	serviceWorkers: 'block',
})
const page = await context.newPage()
const errors = [],
	writes = []
let stage = 'login'
let token
const api = async (path, data) => {
	const r = await context.request.fetch(base + '/api/v2' + path, {
		method: data ? 'POST' : 'GET',
		headers: token ? { Authorization: 'Bearer ' + token } : {},
		data,
		maxRedirects: 0,
	})
	assert.ok(r.ok(), 'HTTP ' + r.status())
	return r.json()
}
const click = (node) => (mobile ? node.tap() : node.click())
const shot = (name) => page.screenshot({ path: join(folder, name + '-' + width + '.png') })
page.on('pageerror', (err) => errors.push(err.name))
page.on('request', (req) => {
	const url = new URL(req.url())
	if (/^https?:$/.test(url.protocol) && url.origin !== base) errors.push('external')
	if (req.method() === 'PATCH' && /\/tasks\/\d+$/.test(url.pathname)) writes.push(url.pathname)
})
async function baseline() {
	await context.addInitScript(
		({ token, base }) => {
			localStorage.setItem('API_URL', base)
			localStorage.setItem('token', token)
		},
		{ token, base },
	)
	await page.goto(base + '/', { waitUntil: 'domcontentloaded' })
	await page.waitForFunction(
		() => typeof document.querySelector('#app')?.__vue_app__?.config.globalProperties.$notify === 'function',
	)
	await expect(page.locator('.guide-welcome')).toBeVisible()
	await page.evaluate(() => {
		const notify = document.querySelector('#app').__vue_app__.config.globalProperties.$notify
		for (let i = 0; i < 2; i++) notify({ type: 'success', title: 'Test', text: 'Duplicate Test' })
	})
	const ack = page
		.locator('.global-notification .vue-notification.success')
		.filter({ hasText: 'Duplicate Test' })
	await expect(ack).toHaveCount(1)
	await expect(ack).toContainText('×2')
	await shot('baseline')
	assert.equal(writes.length, 0)
}
async function current() {
	const project = await api('/projects', { title: 'Completion desk' })
	const tasks = []
	for (let i = 0; i < 4; i++) {
		tasks.push(
			await api('/projects/' + project.id + '/tasks', {
				title: 'Synthetic survey ' + (i + 1),
				due_date: new Date(Date.now() + 300000 * (i + 1)).toISOString(),
			}),
		)
	}
	await page.goto(base + '/?station=' + project.id + '&view=current&scope=all', {
		waitUntil: 'domcontentloaded',
	})
	const finish = (n) => page.locator('.finish[data-task="' + tasks[n].id + '"]')
	const ack = page.locator('.confirmation-layer .ack')
	const label = zh ? '任务已完成' : 'Task completed'
	stage = 'first completion'
	await expect(finish(0)).toBeEnabled()
	await click(finish(0))
	await expect(ack).toContainText(label)
	await expect(ack).not.toContainText('×')
	await expect(finish(0)).toHaveCount(0)
	stage = 'second completion'
	await expect(finish(1)).toHaveAttribute('aria-disabled', 'false')
	await click(finish(1))
	await expect(ack).toHaveCount(1)
	await expect(ack).toContainText('×2')
	assert.ok(!(await ack.innerText()).includes('Synthetic survey'))
	await expect(ack).toBeInViewport({ ratio: 1 })
	await expect(ack.locator('button')).toBeInViewport({ ratio: 1 })
	await shot('counted')
	assert.equal(writes.length, 2)
	await click(ack.locator('button'))
	await expect(ack).toHaveCount(0)
	for (const item of tasks.slice(0, 2)) assert.equal((await api('/tasks/' + item.id)).done, true)
	stage = 'expiry'
	await expect(finish(2)).toHaveAttribute('aria-disabled', 'false')
	await click(finish(2))
	await expect(ack).toContainText(label)
	await expect(ack).not.toContainText('×')
	if (!mobile) {
		await ack.locator('button').focus()
		await page.waitForTimeout(4750)
		await expect(ack).toHaveCount(1)
		await finish(3).focus()
	}
	await expect(ack).toHaveCount(0)
	stage = 'failed operation'
	let failed = 0
	await page.route('**/api/v2/tasks/' + tasks[3].id, (route) => {
		if (route.request().method() !== 'PATCH') return route.continue()
		failed++
		return route.fulfill({ status: 503, json: { message: 'Offline for fixture' } })
	})
	await click(finish(3))
	await expect(
		page
			.locator('.desk [role="alert"]')
			.filter({ hasText: zh ? '未能确认完成' : 'Could not confirm completion' }),
	).toBeVisible()
	await expect(ack).toHaveCount(0)
	assert.equal(failed, 1)
	assert.equal((await api('/tasks/' + tasks[3].id)).done, false)
	assert.equal(writes.length, 4)
}
try {
	token = (await api('/login', { username: zh ? 'mapper' : 'reader', password })).token
	assert.ok(token)
	stage = variant
	if (legacy) await baseline()
	else await current()
	assert.deepEqual(errors, [])
	console.log('PASS', variant, engine, width, 'task requests', writes.length)
} catch (e) {
	console.error(
		'FAIL',
		stage,
		e.name,
		e.stack
			?.split('\n')
			.filter((l) => l.includes('feedback.mjs'))
			.slice(-3),
	)
	await shot('failure').catch(() => {})
	process.exitCode = 1
} finally {
	await context.close()
	await browser.close()
}
