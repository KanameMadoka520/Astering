import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { chromium, expect } from '@playwright/test'

const { base, password, mode, output, widths, project, card, view, ownerToken, bytes, pictureAsset } = JSON.parse(readFileSync(0, 'utf8'))
assert.match(base, /^http:\/\/127\.0\.0\.1:[1-9]\d+$/)
assert(!process.env.DATABASE_URL)
const browser = await chromium.launch({ executablePath: process.env.BROWSER_PATH })
const path = `/projects/${project.id}`
const boardURL = base + path + '/' + view
const endpoint = `${base}/api/v2${path}/background`
const legacy = mode === 'legacy'
const before = mode === 'before' || mode === 'cache-before'
const themes = { 320: 'light', 390: 'dark', 1366: 'stars' }
const button = (root, name) => root.getByRole('button', { name, exact: true })

async function actor(width, user = 'reader') {
	const touch = width < 500
	const lang = width === 320 && !legacy ? 'zh-CN' : 'en'
	const context = await browser.newContext({ locale: lang, hasTouch: touch, isMobile: touch,
		viewport: { width, height: touch ? 844 : 900 }, reducedMotion: 'reduce', serviceWorkers: 'block' })
	const page = await context.newPage()
	page.setDefaultTimeout(12000)
	const outside = [], errors = [], writes = []
	page.on('request', (request) => {
		const url = new URL(request.url())
		if (['http:', 'https:'].includes(url.protocol) && url.origin !== base) outside.push(url.hostname)
		if (url.pathname.startsWith('/api/v2/projects/') && !['GET', 'HEAD'].includes(request.method())) writes.push(request.method())
	})
	page.on('pageerror', (error) => errors.push(error.name))
	assert.match(project.title, /^Windward landscape survey$/)
	let token = ownerToken
	if (!legacy && user) {
		const login = await context.request.post(base + '/api/v2/login', { data: { username: user, password } })
		assert.equal(login.status(), 200)
		token = (await login.json()).token
		const me = await context.request.get(base + '/api/v2/user', { headers: { Authorization: 'Bearer ' + token } })
		assert.equal(me.status(), 200)
		const { id } = await me.json()
		await page.addInitScript(({ id, theme, lang }) => {
			for (const suffix of ['auto', 'light', 'dark', 'stars']) localStorage.setItem(`astering.ui.person.${id}.theme.${suffix}`, theme)
			for (const suffix of ['auto', 'en', 'zh-CN']) localStorage.setItem(`astering.ui.person.${id}.lang.${suffix}`, lang)
		}, { id, theme: themes[width], lang })
	}
	if (legacy) await page.addInitScript(({ base, token }) => {
		localStorage.setItem('API_URL', base)
		localStorage.setItem('token', token)
	}, { base, token })
	const click = (node) => touch ? node.tap() : node.click()
	const shot = (name) => page.screenshot({ path: join(output, `${width}-${name}.png`) })
	const close = async () => {
		await context.close()
		assert.deepEqual({ outside, errors, writes }, { outside: [], errors: [], writes: [] })
	}
	return { context, page, touch, lang, click, shot, close, token }
}

function boardImage(page) {
	return page.locator(before ? '.backdrop-picture img' : 'img.project-backdrop')
}

async function ready(page) {
	const picture = boardImage(page)
	await expect(picture).toBeVisible()
	await expect.poll(() => picture.evaluate((img) => img.complete && img.naturalWidth > 0)).toBe(true)
	await expect(page.locator('.backdrop-bound')).toHaveClass(/papered/)
	return picture.getAttribute('src')
}

async function revokedURL(page, url) {
	await expect.poll(() => page.evaluate((url) => fetch(url).then(() => false, () => true), url)).toBe(true)
}

async function fit(page) {
	assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1))
}

async function exercise(width) {
	const { page, context, lang, click, shot, close } = await actor(width)
	const zh = lang === 'zh-CN'
	const report = { mode, width, theme: themes[width] }
	let step = 'board and image'
	let requests = 0
	const began = Promise.withResolvers()
	const release = Promise.withResolvers()
	try {
		if (!legacy) await page.route(endpoint, async (route) => {
			requests++
			if (requests > 1) return route.continue()
			began.resolve()
			await release.promise
			if (width === 390) return route.fulfill({ contentType: 'image/jpeg', body: 'synthetic image decode error' })
			return route.fulfill({ status: 503, json: { message: 'Synthetic background unavailable' } })
		})
		await page.goto(boardURL)
		if (legacy) {
			await expect(page.getByText(card.title, { exact: true }).first()).toBeVisible()
			await expect(page.locator('.app-container-background')).toHaveClass(/is-visible/)
			report.image = await page.locator('.app-container-background').evaluate((node) => !!node.style.backgroundImage.includes('blob:'))
			assert.equal(report.image, true)
			await fit(page)
			await shot('legacy-board')
			return
		}
		const title = page.getByRole('heading', { name: project.title, exact: true, level: 1 })
		const task = page.locator(`[data-open="${card.id}"]`)
		await expect(title).toBeVisible()
		await expect(task).toBeVisible()
		await expect(page.locator('html')).toHaveAttribute('data-tone', themes[width])
		await began.promise
		await expect(page.locator('.backdrop-bound')).not.toHaveClass(/papered/)
		const top = (await title.boundingBox()).y
		const failing = page.waitForResponse((response) => response.url() === endpoint)
		release.resolve()
		assert.equal((await failing).status(), width === 390 ? 200 : 503)
		step = 'failed image with usable board'
		const retry = button(page, zh ? '重试背景' : 'Retry background')
		const error = page.getByText(zh ? '未能加载项目背景。' : 'Background could not load.', { exact: true })
		if (before) {
			await expect.poll(() => requests).toBe(1)
			await expect(error).toHaveCount(0)
			await expect(retry).toHaveCount(0)
			await expect(task).toBeVisible()
			await shot('baseline-silent-fallback')
			report.reads = requests
			return
		}
		await expect(error).toBeVisible()
		assert.equal(Math.round((await title.boundingBox()).y), Math.round(top), 'recovery does not move the header')
		await expect(task).toBeVisible()
		await fit(page)
		await shot('fallback')
		step = 'explicit retry'
		await retry.press('Enter')
		const blob = await ready(page)
		assert.match(blob, /^blob:/)
		await expect(retry).toHaveCount(0)
		await expect(title.getByRole('button')).toBeFocused()
		assert.equal(requests, 2)
		const cover = page.locator(`[data-card="${card.id}"] .cover img`)
		await expect.poll(() => cover.evaluate((img) => img.complete && img.naturalWidth > 0)).toBe(true)
		const coverBlob = await cover.getAttribute('src')
		await shot('recovered')
		await page.emulateMedia({ media: 'print' })
		await expect(boardImage(page)).toBeHidden()
		await page.emulateMedia({ media: 'screen', forcedColors: 'active' })
		await expect(boardImage(page)).toBeHidden()
		await page.emulateMedia({ forcedColors: 'none' })
		step = 'mask and restore'
		const maskName = zh ? '截图脱敏' : 'Mask for screenshot'
		let mask = button(page, maskName)
		if (!await mask.isVisible()) {
			await click(button(page, zh ? '显示设置' : 'Display settings'))
			mask = button(page.getByRole('dialog'), maskName)
		}
		await click(mask)
		const preview = page.getByRole('dialog', { name: zh ? '隐私截图预览' : 'Private screenshot preview', exact: true })
		await expect(preview).toBeVisible()
		await expect(boardImage(page)).toHaveCount(0)
		await expect(cover).toHaveCount(0)
		await expect(page).toHaveTitle('Astering')
		await revokedURL(page, blob)
		await revokedURL(page, coverBlob)
		await shot('masked')
		await click(button(preview, zh ? '恢复真实内容' : 'Restore real content'))
		await ready(page)
		assert.equal(requests, 3)
		report.reads = requests
		report.failure = width === 390 ? 'corrupt image' : 503
		report.recovered = report.redacted = true
		if (width === 1366) {
			step = 'project directory cover'
			await page.goto(base + '/projects')
			const open = button(page, 'Preview ' + project.title)
			await expect(open).toBeVisible()
			await click(open)
			const cover = page.getByRole('img', { name: 'Project background', exact: true })
			await expect.poll(() => cover.evaluate((img) => img.complete && img.naturalWidth > 0)).toBe(true)
			await shot('project-cover')
		}
	} catch (error) {
		console.error(width, mode, step)
		await shot('failed').catch(() => undefined)
		throw error
	} finally {
		release.resolve()
		await close()
		writeFileSync(join(output, `${width}-summary.json`), JSON.stringify(report, null, 2))
	}
}

async function cache(width) {
	const { page, context, close, shot } = await actor(width)
	try {
		const cdp = await context.newCDPSession(page)
		await cdp.send('Network.enable')
		const ids = new Set(), status = new Map(), conditional = new Map(), transfer = new Map()
		cdp.on('Network.requestWillBeSent', ({ requestId, request }) => { if (request.url === endpoint) ids.add(requestId) })
		cdp.on('Network.responseReceivedExtraInfo', ({ requestId, statusCode }) => status.set(requestId, statusCode))
		cdp.on('Network.requestWillBeSentExtraInfo', ({ requestId, headers }) => conditional.set(requestId,
			Object.keys(headers).some((name) => name.toLowerCase() === 'if-none-match')))
		cdp.on('Network.loadingFinished', ({ requestId, encodedDataLength }) => transfer.set(requestId, encodedDataLength))
		await page.goto(boardURL)
		await ready(page)
		await page.reload()
		await ready(page)
		const statuses = before ? [200, 200] : [200, 304]
		const conditions = [false, !before]
		await expect.poll(() => [...ids].map((id) => status.get(id))).toEqual(statuses)
		assert.deepEqual([...ids].map((id) => conditional.get(id)), conditions)
		const wire = [...ids].map((id) => transfer.get(id))
		assert(wire[0] >= bytes && (before ? wire[1] >= bytes : wire[1] < 2048))
		const report = { width, statuses, conditional: conditions, encodedBytes: wire, imageBytes: bytes }
		console.log(JSON.stringify(report))
		writeFileSync(join(output, `${width}-cache.json`), JSON.stringify(report, null, 2))
		await shot('revalidated')
	} finally {
		await close()
	}
}

async function mediaModule(width) {
	const { page, close, shot } = await actor(width)
	let blocked = true, failures = 0, recovered = 0
	try {
		assert.match(pictureAsset, /^\/assets\/Picture-[\w-]+\.js$/)
		await page.route((url) => url.pathname === pictureAsset, (route) => {
			if (blocked) {
				failures++
				return route.fulfill({ status: 503, contentType: 'text/javascript', body: '' })
			}
			recovered++
			return route.continue()
		})
		await page.goto(boardURL)
		await expect(page.locator(`[data-open="${card.id}"]`)).toBeVisible()
		const retry = button(page, 'Retry background')
		await expect(retry).toBeVisible()
		await shot('module-fallback')
		blocked = false
		await retry.press('Enter')
		await ready(page)
		assert(failures > 0 && recovered > 0)
		const report = { width, injectedModuleErrors: failures, recovered }
		writeFileSync(join(output, 'module.json'), JSON.stringify(report, null, 2))
		console.log(JSON.stringify(report))
	} finally {
		await close()
	}
}

async function identity(width) {
	const { page, context, click, close, shot } = await actor(width, null)
	let token
	let step = 'sign in'
	const release = Promise.withResolvers()
	const signIn = async (username) => {
		await page.getByRole('textbox', { name: /Username|用户名/ }).fill(username)
		await page.locator('#password').fill(password)
		const login = page.waitForResponse((response) => response.url() === base + '/api/v2/login' && response.ok())
		await click(page.locator('button[type=submit]'))
		token = (await (await login).json()).token
		await expect(page.locator('.identity')).toBeVisible()
	}
	const chooser = async () => {
		await click(page.locator('.identity'))
		await click(button(page, 'Remember and switch'))
	}
	const switchTo = async (user) => {
		await chooser()
		const changed = page.waitForResponse((response) => response.url().endsWith('/account-sessions/switch') && response.ok())
		await click(page.locator('.remember').filter({ hasText: user }).getByRole('button').first())
		token = (await (await changed).json()).token
	}
	try {
		await page.goto(base + '/login')
		await signIn('editor')
		await page.goto(boardURL)
		await ready(page)
		await chooser()
		await signIn('visitor')
		await switchTo('editor')
		await page.goto(boardURL)
		const old = await ready(page)
		step = 'switch account while an authorized image is returning'
		let gotBytes = false
		const hold = async (route) => {
			const response = await route.fetch()
			gotBytes = response.ok()
			await release.promise
			await route.fulfill({ response }).catch(() => undefined)
		}
		await page.route(endpoint, hold)
		await page.evaluate(() => window.dispatchEvent(new Event('focus')))
		await expect.poll(() => gotBytes).toBe(true)
		await page.evaluate(() => (window.boardBackdrops = true))
		await switchTo('visitor')
		await expect(boardImage(page)).toHaveCount(0)
		await expect(page.getByText(project.title, { exact: true })).toHaveCount(0)
		assert(await page.evaluate(() => window.boardBackdrops))
		await revokedURL(page, old)
		release.resolve()
		await page.unroute(endpoint, hold)
		await expect(boardImage(page)).toHaveCount(0)
		await shot('switch-hidden')
		await switchTo('editor')
		const reader = { Authorization: 'Bearer ' + token }
		const ownerProof = { Authorization: 'Bearer ' + ownerToken }
		const releases = []
		for (const event of ['offline then online', 'online', 'focus']) {
			step = 'revoke and resume: ' + event
			await page.goto(boardURL)
			const previous = await ready(page)
			const first = await context.request.get(endpoint, { headers: reader })
			assert.equal(first.status(), 200)
			const tag = first.headers().etag
			assert(tag)
			if (event === 'offline then online') {
				await context.setOffline(true)
				await expect.poll(() => page.evaluate(() => navigator.onLine)).toBe(false)
			}
			const cut = await context.request.delete(`${base}/api/v2${path}/users/editor`, { headers: ownerProof })
			assert.equal(cut.status(), 204)
			const denied = await context.request.get(endpoint, { headers: { ...reader, 'If-None-Match': tag } })
			assert([401, 403, 404].includes(denied.status()))
			if (event === 'offline then online') {
				await context.setOffline(false)
				await expect.poll(() => page.evaluate(() => navigator.onLine)).toBe(true)
			} else await page.evaluate((name) => window.dispatchEvent(new Event(name)), event)
			await expect(boardImage(page)).toHaveCount(0, { timeout: 15000 })
			await revokedURL(page, previous)
			await expect(page.getByText(project.title, { exact: true })).toHaveCount(0)
			await expect(page.locator(`[data-open="${card.id}"]`)).toHaveCount(0)
			await expect.poll(() => page.title()).not.toContain(project.title)
			const stillVisible = await page.getByText(project.title, { exact: true }).first().isVisible()
			releases.push({ event, denied: denied.status(), oldURLReleased: true, catalogStillVisible: stillVisible })
			await shot('revoked-' + event.replaceAll(' ', '-'))
			if (event !== 'focus') {
				const grant = await context.request.post(`${base}/api/v2${path}/users`, {
					headers: ownerProof, data: { username: 'editor', permission: 0 },
				})
				assert.equal(grant.status(), 201)
			}
		}
		const owner = await context.request.get(endpoint, { headers: { Authorization: 'Bearer ' + ownerToken } })
		assert.equal(owner.status(), 200)
		assert.equal((await owner.body()).length, bytes)
		const report = { width, releases, lateResponseAfterSwitch: true, ownerBytes: bytes }
		writeFileSync(join(output, 'identity.json'), JSON.stringify(report, null, 2))
		console.log(JSON.stringify(report))
	} catch (error) {
		console.error(width, mode, step)
		await shot('failed').catch(() => undefined)
		throw error
	} finally {
		release.resolve()
		await close()
	}
}

async function live(width) {
	const { page, context, shot, close } = await actor(width, 'editor')
	const headers = { Authorization: 'Bearer ' + ownerToken }
	const share = `${base}/api/v2${path}/users`
	const item = page.locator(`[data-open="${card.id}"]`)
	const counts = { ready: 0, access: 0, gap: 0 }
	page.on('websocket', (socket) => {
		socket.on('framereceived', ({ payload }) => {
			const body = JSON.parse(String(payload))
			if (body.action === 'auth.success' && body.subscribed?.includes('project.access.changed')) counts.ready++
			if (body.event === 'project.access.changed') {
				assert.deepEqual(Object.keys(body.data), ['user_id'])
				counts.access++
			}
		})
		socket.on('close', () => counts.gap++)
	})
	const revoke = async () => {
		const begin = Date.now()
		assert.equal((await context.request.delete(share + '/editor', { headers })).status(), 204)
		await expect(item).toHaveCount(0)
		await expect(boardImage(page)).toHaveCount(0)
		await expect(page.getByText(project.title, { exact: true })).toHaveCount(0)
		await expect.poll(() => page.title()).not.toContain(project.title)
		return Date.now() - begin
	}
	try {
		await page.goto(boardURL)
		const src = await ready(page)
		await expect(item).toBeVisible()
		await expect.poll(() => counts.ready).toBe(1)
		await page.evaluate(() => (window.sameWorkspace = true))
		const withPhoto = await revoke()
		await revokedURL(page, src)
		await shot('live-removed')
		assert.equal((await context.request.delete(endpoint, { headers })).status(), 200)
		assert.equal((await context.request.post(share, { headers, data: { username: 'editor', permission: 0 } })).status(), 201)
		await expect(item).toBeVisible()
		await expect(boardImage(page)).toHaveCount(0)
		const withoutPhoto = await revoke()
		await shot('live-removed-plain')
		assert(await page.evaluate(() => window.sameWorkspace))
		assert.deepEqual(counts, { ready: 1, access: 3, gap: 0 })
		const report = { width, withPhoto, withoutPhoto, ...counts }
		writeFileSync(join(output, `live-${width}.json`), JSON.stringify(report, null, 2))
		console.log(JSON.stringify(report))
	} finally {
		await close()
	}
}

// Hold the first real authentication frame in the browser so that the server
// has no subscriber when the revocation commits. No frame leaves this page.
async function initialGap(width) {
	const { page, context, shot, close } = await actor(width, 'editor')
	const headers = { Authorization: 'Bearer ' + ownerToken }
	const item = page.locator(`[data-open="${card.id}"]`)
	let readyCount = 0, events = 0
	page.on('websocket', (socket) => {
		socket.on('framereceived', ({ payload }) => {
			const body = JSON.parse(String(payload))
			if (body.action === 'auth.success' && body.subscribed?.includes('project.access.changed')) readyCount++
			if (body.event === 'project.access.changed') events++
		})
	})
	await page.addInitScript(() => {
		const send = WebSocket.prototype.send
		WebSocket.prototype.send = function (data) {
			if (new URL(this.url).pathname !== '/api/v2/ws') return send.call(this, data)
			WebSocket.prototype.send = send
			window.waitingForTest = true
			window.addEventListener('continue-auth', () => send.call(this, data), { once: true })
		}
	})
	try {
		await page.goto(boardURL)
		const src = await ready(page)
		await expect(item).toBeVisible()
		await page.waitForFunction(() => window.waitingForTest)
		assert.equal(readyCount, 0)
		const cut = await context.request.delete(`${base}/api/v2${path}/users/editor`, { headers })
		assert.equal(cut.status(), 204)
		const begin = Date.now()
		await page.evaluate(() => window.dispatchEvent(new Event('continue-auth')))
		await expect.poll(() => readyCount).toBe(1)
		await expect(item).toHaveCount(0, { timeout: 3500 })
		await expect(page.getByText(project.title, { exact: true })).toHaveCount(0)
		await expect.poll(() => page.title()).not.toContain(project.title)
		await revokedURL(page, src)
		assert.equal(events, 0)
		console.log(JSON.stringify({ width, readyCount, events, removedAfter: Date.now() - begin }))
	} catch (error) {
		await shot('initial-gap')
		throw error
	} finally {
		await close()
	}
}

try {
	if (mode === 'gap') await initialGap(widths[0])
	else if (mode === 'live') await live(widths[0])
	else if (mode === 'cache' || mode === 'cache-before') await cache(widths[0])
	else if (mode === 'identity') await identity(widths[0])
	else if (mode === 'module') await mediaModule(widths[0])
	else for (const width of widths) {
		await exercise(width)
		console.log(mode, width, 'board and backdrop PASS')
	}
} finally {
	await browser.close()
}
