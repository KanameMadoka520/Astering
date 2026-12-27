/** Observe the network *behind* an installed worker. A loopback-only relay
 * counts actual asset GETs. No request interception, header or body logging. */
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer, request } from 'node:http'
import { browser, url as upstream, ENGINE, LAB_LOGIN } from './lab.mjs'
import { expect as baseExpect } from '@playwright/test'
const expect = baseExpect.configure({ timeout: 11000 })
const peer = new URL(upstream)
assert.equal(peer.hostname, '127.0.0.1')
const errors = []
let current
const server = createServer((req, res) => {
	if (
		req.headers.host !== server.address().address + ':' + server.address().port ||
		!req.url?.startsWith('/') ||
		req.url.startsWith('//') ||
		req.url.includes('\\') ||
		(!['GET', 'HEAD'].includes(req.method) &&
			!['/api/v2/login', '/api/v2/user/token/refresh'].includes(req.url))
	) {
		errors.push('unexpected request')
		res.statusCode = 403
		return res.end()
	}
	const capture = current
	const detail = /^\/assets\/DetailFields-[A-Za-z0-9_-]{8}\.(css|js)$/.exec(req.url)?.[1]
	const speculating = capture && !capture.selected
	if (speculating && /^\/api\/v2\/tasks\//.test(req.url)) errors.push('speculative task data')
	if (capture && detail) {
		capture.events.push({ kind: detail, before: speculating })
		if (req.headers.authorization) errors.push('unexpected bearer on static resource')
		if (speculating && (req.headers.cookie || req.headers.referer)) errors.push('credentials on preload')
	}
	if (capture && req.url.startsWith('/api/v2/') && req.headers.cookie) capture.hasCookie = true
	const headers = { ...req.headers, host: peer.host }
	if (headers.origin === home) headers.origin = upstream
	const forward = request(
		{ hostname: peer.hostname, port: peer.port, path: req.url, headers, method: req.method },
		(incoming) => {
			const write = () => {
				res.writeHead(incoming.statusCode, incoming.headers)
				incoming.pipe(res)
			}
			if (capture?.delay && detail && speculating) setTimeout(write, 600)
			else write()
		},
	)
	forward.on('error', () => {
		res.destroy()
	})
	req.pipe(forward)
})
server.listen(0, '127.0.0.1')
await once(server, 'listening')
const home = 'http://127.0.0.1:' + server.address().port
let target, state
async function exercise(mode) {
	const demand = ['idle', 'racing'].includes(mode)
	const context = await browser.newContext({
		locale: 'zh-CN',
		storageState: state,
		serviceWorkers: mode === 'blocked' ? 'block' : 'allow',
		viewport: { width: 1366, height: 720 },
	})
	const page = await context.newPage()
	page.on('pageerror', (e) => errors.push(e.name))
	page.setDefaultTimeout(11000)
	if (mode === 'save' || mode === 'slow') {
		await page.addInitScript(
			(name) =>
				Object.defineProperty(navigator, 'connection', {
					value: { saveData: name === 'save', effectiveType: name === 'slow' ? '2g' : '4g' },
				}),
			mode,
		)
	}
	const detail = 'dialog.detail[open]'
	const trial = (current = { selected: false, delay: mode === 'racing', events: [] })
	const count = () => trial.events.filter((e) => e.before).length
	try {
		await page.goto(home + target)
		await expect(page.locator('[data-board] [data-card] [data-open]').first()).toBeVisible()
		if (mode !== 'blocked') await page.waitForFunction(() => navigator.serviceWorker.controller)
		if (demand) await expect.poll(count, { intervals: [30, 55, 80] }).toBe(2)
		if (mode !== 'racing') {
			await page.evaluate(() => {
				navigator.serviceWorker?.controller?.postMessage('astering:board:boguskey')
				navigator.serviceWorker?.controller?.postMessage({ url: '/api/v2/tasks/9' })
			})
			await page.waitForTimeout(720)
			assert.equal(count(), demand ? 2 : 0)
		}
		trial.selected = true
		await page.locator('[data-board] [data-card] [data-open]').first().click()
		await expect(page.locator(detail + ' .discussion')).toBeVisible()
		await expect(page.locator(detail + ' .description')).toBeVisible()
		await page.waitForTimeout(80)
		assert.ok(trial.hasCookie)
		assert.deepEqual(trial.events.map((e) => e.kind).sort(), ['css', 'js'])
		state = await context.storageState()
		console.log(
			'PASS',
			ENGINE,
			mode,
			'early',
			count(),
			'origin requests',
			trial.events.length,
			'private detail only after click',
		)
	} catch (e) {
		console.log('FAIL', ENGINE, mode, 'requests', trial.events)
		throw e
	} finally {
		current = null
		await context.close()
	}
}
try {
	const ctx = await browser.newContext()
	const login = await ctx.request.post(home + '/api/v2/login', {
		data: { username: 'mapper', password: LAB_LOGIN },
	})
	assert.ok(login.ok())
	const { token } = await login.json()
	const query = await ctx.request.get(home + '/api/v2/projects/12', {
		headers: { authorization: 'Bearer ' + token },
	})
	const project = await query.json()
	assert.equal(project.identifier, 'ATLAS')
	const view = project.views.find((v) => v.view_kind === 'kanban')
	target = '/projects/' + project.id + '/' + view.id
	state = await ctx.storageState()
	await ctx.close()
	for (const mode of ['idle', 'racing', 'save', 'slow', 'blocked']) await exercise(mode)
	assert.deepEqual(errors, [])
} finally {
	await browser.close()
	server.close()
	server.closeAllConnections()
}
