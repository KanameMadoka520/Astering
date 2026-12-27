/** Hold specific reads in the isolated lab to exercise the directory / board race.
 * No headers, cookie stores, response data or URLs in the report. */
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { chromium, firefox, webkit, expect as playwrightExpect } from '@playwright/test'
const { LAB_ORIGIN: base, LAB_LOGIN, ENGINE = 'chromium' } = process.env
assert.ok(
	LAB_LOGIN && process.env.DATABASE_URL?.endsWith('/candidate') && /^http:\/\/127\.0\.0\.1:\d+$/.test(base),
)
const expect = playwrightExpect.configure({ timeout: 9000 })
const other = {
	username: 'profile' + randomBytes(5).toString('hex'),
	password: randomBytes(20).toString('hex'),
}
execFileSync('python3', ['-B', '../tools/rewrite/settings/fixture.py'], { input: JSON.stringify(other) })
const browser = await { chromium, firefox, webkit }[ENGINE].launch({
	executablePath: process.env.BROWSER_PATH,
})
const errors = []
try {
	const ctx = await browser.newContext({ locale: 'zh-CN', viewport: { width: 1366, height: 820 } })
	const result = await ctx.request.post(base + '/api/v2/login', {
		data: { username: 'mapper', password: LAB_LOGIN },
	})
	assert.ok(result.ok())
	const { token } = await result.json()
	const query = await ctx.request.get(
		base + '/api/v2/projects?expand=permissions&is_archived=true&per_page=50',
		{ headers: { authorization: 'Bearer ' + token } },
	)
	assert.ok(query.ok())
	const projects = await query.json()
	assert.ok(projects.total_pages > 1)
	const project = projects.items.find((p) => p.identifier === 'ATLAS')
	const view = project.views.find((v) => v.view_kind === 'kanban')
	const target = base + '/projects/' + project.id + '/' + view.id
	const p = await ctx.newPage()
	p.setDefaultTimeout(11000)
	p.on('pageerror', (err) => errors.push(err.name))
	p.on('request', (req) => {
		const url = new URL(req.url())
		if (url.origin !== base && !['data:', 'blob:'].includes(url.protocol)) errors.push('external')
	})
	await p.addInitScript(() => {
		const mode = sessionStorage.getItem('trial') || 'race'
		const native = window.fetch
		let release
		const gate = new Promise((resolve) => {
			release = resolve
		})
		window.release = release
		const tracker = (window.tracker = {
			user: false,
			preAuth: 0,
			pages: [],
			waiting: 0,
			cancelled: 0,
			read: 0,
			completed: 0,
			late: 0,
			exposed: 0,
			blocked: 0,
			task: 0,
			revoked: false,
		})
		const look = () => {
			if (
				tracker.revoked &&
				(document.querySelector('[data-board],[data-card],[data-open],.detail') ||
					/ATLAS/.test(document.body?.innerText ?? ''))
			)
				tracker.exposed++
		}
		new MutationObserver(look).observe(document, { subtree: true, childList: true })
		const blocked = (signal) => {
			signal.throwIfAborted()
			return new Promise((resolve, reject) => {
				const stop = () => {
					tracker.cancelled++
					reject(signal.reason)
				}
				signal.addEventListener('abort', stop, { once: true })
				gate.then(() => {
					signal.removeEventListener('abort', stop)
					resolve()
				})
			})
		}
		window.fetch = async function (input, options) {
			const source = input instanceof Request ? input : undefined
			const url = new URL(source?.url ?? input, location.href)
			const method = options?.method ?? source?.method ?? 'GET'
			const signal = options?.signal ?? source?.signal
			const send = () => native.call(this, input, options)
			const allowed =
				method === 'POST' && ['/api/v2/user/token/refresh', '/api/v2/login'].includes(url.pathname)
			if (url.origin !== location.origin || (!allowed && !['GET', 'HEAD'].includes(method))) {
				tracker.blocked++
				throw Error('Unexpected non-read operation')
			}
			if (url.pathname === '/api/v2/user') {
				const reply = await send()
				tracker.user = reply.ok
				return reply
			}
			if (url.pathname === '/api/v2/projects') {
				if (!tracker.user) tracker.preAuth++
				const page = Number(url.searchParams.get('page'))
				tracker.pages.push(page)
				if (page > 1 && !tracker.revoked) {
					tracker.waiting++
					await blocked(signal)
					if (mode === 'deny' && page === 2 && tracker.pages.filter((n) => n === 2).length === 1)
						return Response.json({}, { status: 403 })
				}
			}
			if (url.pathname.endsWith('/buckets/tasks')) {
				if (!tracker.user) tracker.preAuth++
				tracker.read++
				if (mode === 'navigate' || mode === 'account') await blocked(signal)
				const reply = await send()
				if (tracker.revoked) tracker.late++
				tracker.completed++
				return reply
			}
			if (/^\/api\/v2\/tasks\/\d+$/.test(url.pathname)) tracker.task++
			return send()
		}
	})
	const metrics = () => p.evaluate(() => window.tracker)
	for (const mode of ['race', 'deny', 'navigate', 'account']) {
		if (mode !== 'race') await p.evaluate((mode) => sessionStorage.setItem('trial', mode), mode)
		await p.goto(target)
		const interrupted = ['navigate', 'account'].includes(mode)
		await p.waitForFunction(
			(interrupted) => tracker.waiting > 0 && (interrupted ? tracker.read === 1 : tracker.completed === 1),
			interrupted,
		)
		await p.waitForTimeout(100)
		await expect(p.locator('[data-board],[data-card],.detail')).toHaveCount(0)
		const before = await metrics()
		assert.equal(before.read, 1)
		assert.equal(before.preAuth, 0)
		assert.equal(before.task, 0)
		assert.equal(before.pages.filter((n) => n === 1).length, 1)
		if (mode === 'race' || mode === 'deny') {
			await p.evaluate(() => window.release())
			if (mode === 'deny') {
				const retry = p.locator('main').getByRole('button', { name: '重试', exact: true })
				await expect(retry).toBeVisible()
				await expect(p.locator('[data-board]')).toHaveCount(0)
				await retry.click()
			}
			await expect(p.locator('[data-open]').first()).toBeVisible()
			await p.waitForTimeout(125)
			const after = await metrics()
			assert.equal(after.completed, mode === 'race' ? 1 : 2)
			assert.equal(after.read, after.completed)
			if (mode === 'race') assert.equal(new Set(after.pages).size, after.pages.length)
		}
		if (mode === 'navigate') {
			await p.locator('#rail a[href="/projects"]').click()
			await p.waitForFunction(() => tracker.cancelled === 1)
			await p.evaluate(() => window.release())
			await p.waitForURL(base + '/projects')
			await expect(p.locator('[data-board]')).toHaveCount(0)
		}
		if (mode === 'account') {
			await p.evaluate(() => {
				tracker.revoked = true
				const channel = new BroadcastChannel('astering.session')
				channel.postMessage('ended')
				channel.close()
			})
			await p.locator('#password').waitFor()
			await p.waitForFunction(() => tracker.cancelled === tracker.waiting + 1)
			await p.evaluate(() => window.release())
			await p.locator('input[autocomplete=username]').fill(other.username)
			await p.locator('#password').fill(other.password)
			await p.locator('button[type=submit]').click()
			await expect(p.locator('.mast')).toBeVisible()
			await p.waitForTimeout(300)
			const after = await metrics()
			assert.equal(after.late, 0)
			assert.equal(after.exposed, 0)
			assert.equal(after.read, 1)
			await expect(p.locator('[data-board]')).toHaveCount(0)
		}
		const done = await metrics()
		assert.equal(done.blocked, 0)
		assert.equal(done.preAuth, 0)
		console.log(ENGINE, mode, {
			boards: done.read,
			complete: done.completed,
			cancelled: done.cancelled,
			exposed: done.exposed,
		})
	}
	assert.deepEqual(errors, [])
} finally {
	await browser.close()
}
