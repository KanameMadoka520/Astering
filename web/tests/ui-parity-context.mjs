import { chromium, firefox, webkit } from '@playwright/test'
import { readFileSync } from 'node:fs'
import assert from 'node:assert/strict'

// Input comes only from ui_parity_editor.py and its temporary Rust instance.
const { base, password, project, folder, probe, legacyTask, legacyPartialTask, previousRoutineTask } =
	JSON.parse(readFileSync(0, 'utf8'))
assert.ok(/^http:\/\/127\.0\.0\.1:\d+$/.test(base) && Number.isSafeInteger(project) && password)
const engine = process.env.ENGINE ?? 'chromium'
const browser = await { chromium, firefox, webkit }[engine].launch({
	executablePath: process.env.BROWSER_PATH,
})
const api = base + '/api/v2'
const errors = []
async function account(width, name, height = width === 320 ? 640 : 844, { nativeSocket = false } = {}) {
	const touch = width < 500
	const ctx = await browser.newContext({
		locale: width === 320 ? 'zh-CN' : 'en-US',
		viewport: { width, height },
		hasTouch: touch,
		isMobile: touch && engine !== 'firefox',
		serviceWorkers: 'block',
	})
	await ctx.route('**/*', (r) => {
		if (new URL(r.request().url()).origin === base) return r.continue()
		errors.push('external')
		return r.abort()
	})
	const host = new URL(base).host
	await ctx.routeWebSocket(
		(url) => !nativeSocket || url.host !== host,
		(ws) => (new URL(ws.url()).host === host ? ws.connectToServer() : ws.close()),
	)
	const p = await ctx.newPage()
	p.setDefaultTimeout(15000)
	p.on('pageerror', (e) => errors.push(e.name))
	p.on('request', (r) => {
		if (r.resourceType() === 'image' && r.url().includes('/attachments/'))
			errors.push('unauthorized image request')
	})
	const login = await ctx.request.post(api + '/login', { data: { username: name, password } })
	assert.equal(login.status(), 200)
	const headers = { Authorization: 'Bearer ' + (await login.json()).token }
	const me = await ctx.request.get(api + '/user', { headers })
	const uid = (await me.json()).id
	await p.addInitScript(
		({ uid, zh }) => {
			for (const suffix of ['auto', 'zh-CN', 'en'])
				localStorage.setItem('astering.ui.person.' + uid + '.lang.' + suffix, zh ? 'zh-CN' : 'en')
			if (!zh)
				for (const suffix of ['auto', 'dark', 'light', 'stars'])
					localStorage.setItem('astering.ui.person.' + uid + '.theme.' + suffix, 'stars')
		},
		{ uid, zh: width === 320 },
	)
	return { ctx, p, headers }
}

export {
	base,
	api,
	account,
	browser,
	project,
	errors,
	folder,
	probe,
	engine,
	legacyTask,
	legacyPartialTask,
	previousRoutineTask,
}
