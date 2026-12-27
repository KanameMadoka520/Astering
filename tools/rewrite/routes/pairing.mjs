/** Four synthetic browser combinations. Keep the .81 public URL and cookies unchanged. */
import { chromium, webkit } from '@playwright/test'
import assert from 'node:assert/strict'
import { mkdirSync } from 'node:fs'
import http from 'node:http'
import { once } from 'node:events'

const {
	CROSS_OLD: old,
	CROSS_NEW: next,
	LAB_LOGIN: password,
	CROSS_EVIDENCE: folder,
} = process.env
assert.ok(
	/^http:\/\/172\.\d+\.\d+\.\d+:3456$/.test(old) &&
		/^http:\/\/127\.0\.0\.1:\d+$/.test(next),
)
assert.ok(
	password &&
		process.env.ASTERING_LAB_DIR &&
		folder.startsWith(process.env.ASTERING_LAB_DIR + '/'),
)
mkdirSync(folder, { recursive: true, mode: 0o700 })
const host = '127.0.0.1:13456'
const origin = 'http://' + host
const width = Number(process.env.A3_PAIR_WIDTH || '1366')
assert.ok([1366, 390, 320].includes(width))
const browser =
	process.env.A3_PAIR_ENGINE === 'webkit'
		? await webkit.launch({ executablePath: process.env.BROWSER_PATH })
		: await chromium.launch({
				args: ['--disable-background-networking'],
			})

async function exercise(ui, backend) {
	const vue = ui === 'vue'
	const name = ui + '-' + backend
	const front = vue ? old : next
	const back = backend === 'go' ? old : next
	const dest = (req) => {
		assert.equal(req.headers.host, host)
		const upstream = new URL(req.url.startsWith('/api/') ? back : front)
		return {
			hostname: upstream.hostname,
			port: upstream.port,
			path: req.url,
			headers: req.headers,
			method: req.method,
		}
	}
	const server = http.createServer((req, res) => {
		const hop = http.request(dest(req), (reply) => {
			res.writeHead(reply.statusCode, reply.headers)
			reply.pipe(res)
		})
		hop.on('error', () => {
			if (!res.headersSent) res.writeHead(502)
			res.end()
		})
		res.on('close', () => hop.destroy())
		req.pipe(hop)
	})
	const sockets = new Set()
	server.on('connection', (socket) => {
		sockets.add(socket)
		socket.on('close', () => sockets.delete(socket))
		socket.on('error', () => socket.destroy())
	})
	server.on('upgrade', (req, socket, head) => {
		const proxy = http.request(dest(req))
		proxy.on('upgrade', (res, upstream, initial) => {
			socket.write('HTTP/1.1 101 Switching Protocols\r\n')
			for (const [k, v] of Object.entries(res.headers))
				socket.write(k + ': ' + v + '\r\n')
			socket.write('\r\n')
			if (initial.length) socket.write(initial)
			if (head.length) upstream.write(head)
			socket.pipe(upstream).pipe(socket)
			upstream.on('error', () => socket.destroy())
			socket.on('close', () => upstream.destroy())
		})
		proxy.on('response', () => socket.destroy())
		proxy.on('error', () => socket.destroy())
		proxy.end()
	})
	server.listen(13456, '127.0.0.1')
	await once(server, 'listening')
	const ctx = await browser.newContext({
		locale: 'zh-CN',
		viewport: {
			width,
			height: width === 320 ? 640 : width === 390 ? 844 : 900,
		},
		hasTouch: width < 500,
		isMobile: width < 500,
		serviceWorkers: 'block',
	})
	await ctx.route('**/*', (route) => {
		const url = new URL(route.request().url())
		return url.origin === origin ? route.continue() : route.abort()
	})
	const page = await ctx.newPage()
	page.setDefaultTimeout(14500)
	const errors = []
	const writes = []
	let phase = 'open'
	const routeGroup = (path) =>
		path.match(/^\/(?:api\/v[12]\/)?[a-z_-]+/)?.[0] ?? 'other'
	page.on('pageerror', (err) => {
		const path = String(err).match(/https?:\/\/[^/]+(\/[^?\s]+)/)?.[1]
		errors.push(
			phase +
				' client-' +
				(/^[a-zA-Z]+$/.test(err.name) ? err.name : 'fetch') +
				(path ? ' ' + routeGroup(path) : ''),
		)
	})
	page.on('response', (res) => {
		const path = new URL(res.url()).pathname
		if (res.status() >= 400 && ![401, 304].includes(res.status()))
			errors.push(routeGroup(path) + ' ' + res.status())
		if (res.request().method() === 'POST' && path.endsWith('/projects/9/tasks'))
			writes.push(res.status())
	})
	try {
		await page.goto(origin + '/login', { waitUntil: 'domcontentloaded' })
		if (vue) await page.waitForLoadState('networkidle')
		phase = 'authenticate'
		const user = page.locator(
			vue ? '#username' : 'input[autocomplete=username]',
		)
		await user.fill('mapper')
		const input = page.locator('input[type=password]').first()
		await input.fill(password)
		assert.ok(
			(await user.inputValue()) === 'mapper' &&
				(await input.inputValue()) === password,
		)
		const reply = page.waitForResponse(
			(r) =>
				r.request().method() === 'POST' &&
				new URL(r.url()).pathname.endsWith('/login'),
		)
		await page
			.locator(vue ? '.login-submit' : 'button[type=submit].primary')
			.click()
		const auth = await reply
		assert.equal(auth.status(), 200)
		phase = 'session'
		await input.waitFor({ state: 'hidden' })
		await page.waitForLoadState('networkidle')
		phase = 'board'
		await page.goto(origin + '/projects/9/64', {
			waitUntil: 'domcontentloaded',
		})
		const lane = page
			.locator(vue ? '[data-bucket-id="46"]' : '[data-lane="46"]')
			.first()
		await lane.waitFor()
		const card = lane.locator(vue ? '[data-task-id]' : '[data-open]').first()
		await card.waitFor()
		await page.waitForLoadState('networkidle')
		await page.screenshot({ path: folder + '/' + name + '.png' })
		phase = 'create'
		await lane
			.locator(vue ? '.bucket-footer .is-fullwidth' : '[data-add="46"]')
			.first()
			.click()
		const draft = lane.locator(
			vue ? '.kanban-quick-add input' : 'textarea.ba-field',
		)
		const title = 'A3 pairing ' + ui + ' ' + backend
		await draft.fill(title)
		await draft.press('Enter')
		await lane.getByText(title, { exact: true }).first().waitFor()
		assert.deepEqual(writes, [201])
		await page.waitForLoadState('networkidle')
		phase = 'readback'
		await page.reload({ waitUntil: 'domcontentloaded' })
		await lane.getByText(title, { exact: true }).first().waitFor()
		phase = 'search'
		await page.waitForLoadState('networkidle')
		if (width >= 500) await page.keyboard.press('Control+k')
		else if (vue) await page.locator('.quick-actions-trigger:visible').first().tap()
		else {
			const menu = page.getByRole('button', { name: /打开导航|Open navigation/ })
			if (await menu.isVisible()) await menu.tap()
			await page.locator('[data-global-search]:visible').first().tap()
		}
		const lookup = page.locator(
			vue ? '.quick-actions .action-input input' : 'dialog[open] input[role="combobox"]',
		)
		await lookup.waitFor()
		const taskResponse = page.waitForResponse((response) => {
			const url = new URL(response.url())
			return url.pathname === '/api/v2/tasks' && url.searchParams.get('q') === 'SonarReference'
		})
		await lookup.pressSequentially('SonarReference')
		const search = await taskResponse
		assert.equal(search.status(), 200)
		const params = new URL(search.url()).searchParams
		assert.deepEqual(params.getAll('sort_by'), ['done', 'relevance'])
		assert.deepEqual(params.getAll('order_by'), [])
		const results = page.locator(vue ? '.quick-actions .result-item-button' : 'dialog [role="option"]')
		await results.filter({ hasText: 'Coastal reference' }).first().waitFor()
		await page.screenshot({ path: folder + '/' + name + '-lookup.png' })
		phase = 'dismiss'
		await page.keyboard.press('Escape')
		// Native search fields in Chromium clear a populated input before
		// dispatching cancel on the dialog. Do not mask a stuck overlay.
		if (!vue && await lookup.isVisible() && (await lookup.inputValue()) === '') {
			await page.keyboard.press('Escape')
		}
		await lookup.waitFor({ state: 'hidden' })
		assert.deepEqual(errors, [])
		console.log(
			'PASS',
			name,
			'login, board, one write, reload and ranked description search',
			errors.slice(-6),
		)
	} catch (e) {
		console.log(
			'FAIL',
			name,
			phase,
			e.name,
			new URL(page.url()).pathname.slice(0, 60),
			errors.slice(-6),
			writes,
		)
		if (
			phase !== 'authenticate' &&
			!(await page.locator('input[type=password]').count())
		) {
			await page.screenshot({ path: folder + '/' + name + '-failed.png' })
		}
		process.exitCode = 1
	} finally {
		await ctx.close()
		for (const s of sockets) s.destroy()
		server.close()
		await once(server, 'close')
	}
}
try {
	for (const ui of ['vue', 'svelte']) {
		for (const backend of ['go', 'rust']) await exercise(ui, backend)
	}
} finally {
	await browser.close()
	http.globalAgent.destroy()
}
