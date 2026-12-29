import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'

const { base, password, out, nodeRoot, js, css } = JSON.parse(readFileSync(0, 'utf8'))
assert.match(base, /^http:\/\/127\.0\.0\.1:\d+$/)
const require = createRequire(join(nodeRoot, 'package.json'))
const { chromium, request, expect } = require('@playwright/test')
const browser = await chromium.launch({ args: ['--disable-extensions', '--renderer-process-limit=2'] })
const steps = []
let outside = 0
let mediaCalls = 0
const errors = []
const fixture = await request.newContext()
const auth = await fixture.post(base + '/api/v2/login', { data: { username: 'mapper', password } })
assert.equal(auth.status(), 200)
const headers = { Authorization: 'Bearer ' + (await auth.json()).token }
const user = await (await fixture.get(base + '/api/v2/user', { headers })).json()
assert.ok(user.id)
const language = ['zh-CN', 'en'].includes(user.settings?.language) ? user.settings.language : 'auto'
const storageKey = 'astering.ui.person.' + user.id + '.lang.' + language
const title = 'Voice Entry Synthetic Binder'
const note = await fixture.post(base + '/api/v2/notes', {
	headers,
	data: { title, content: 'Synthetic probe' },
})
assert.equal(note.status(), 201)
const notePath = '/notes/' + (await note.json()).id
await fixture.dispose()

function runtime({ storageKey }) {
	localStorage.setItem(storageKey, 'zh-CN')
	let history = []
	let prior = ''
	let scan = 0
	const identify = (node) => {
		const button = node instanceof Element ? node.closest('button') : null
		const tag = button?.getAttribute('aria-label')
		if (tag === '语音控制' || tag === 'Voice control') return 'launcher'
		if (tag === '语音设置' || tag === 'Voice settings') return 'settings'
		if (tag === '重新加载语音' || tag === 'Retry loading voice') return 'module-retry'
		if (node instanceof Element && node.closest('dialog.voice-unit')) return 'panel-other'
		return 'other'
	}
	const add = (data) => {
		if (history.length < 190) history.push({ at: Math.round(performance.now()), ...data })
	}
	const launcher = () =>
		document.querySelector(
			'button[aria-label="语音控制"],button[aria-label="Voice control"],button[aria-label="重新加载语音"],button[aria-label="Retry loading voice"]',
		)
	const capture = () => {
		const button = launcher()
		const panel = document.querySelector('dialog.voice-unit')
		const prefs = panel?.querySelector('button[aria-label="语音设置"], button[aria-label="Voice settings"]')
		const box = button?.getBoundingClientRect()
		const touchHit = box && identify(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2))
		const stage = {
			launch: button && identify(button),
			expanded: button?.getAttribute('aria-expanded'),
			busy: button?.getAttribute('aria-busy'),
			buttonCenter: box && [Math.round(box.x + box.width / 2), Math.round(box.y + box.height / 2)],
			touchHit,
			open: !!panel?.open,
			stop: !!panel?.querySelector('.v-stop'),
			settings: !!prefs,
			settingsDisabled: !!prefs?.disabled,
			settingsExpanded: prefs?.getAttribute('aria-expanded'),
		}
		const key = JSON.stringify(stage)
		if (key !== prior) add({ kind: 'frame', stage })
		prior = key
	}
	const frame = () => {
		capture()
		if (scan++ < 520) requestAnimationFrame(frame)
	}
	requestAnimationFrame(frame)
	for (const kind of ['pointerdown', 'pointerup', 'pointercancel', 'click']) {
		window.addEventListener(
			kind,
			(event) => {
				const target = identify(event.target)
				add({ kind, target, trusted: event.isTrusted, pointer: event.pointerType ?? null })
			},
			{ capture: true, passive: true },
		)
	}
	document.addEventListener(
		'close',
		(event) => {
			if (event.target.matches?.('dialog.voice-unit')) add({ kind: 'dialog-close' })
		},
		true,
	)
	window.addEventListener('pagehide', () => add({ kind: 'pagehide' }))
	window.addEventListener('voice-replace', () => add({ kind: 'voice-replace' }), true)
	if (navigator.mediaDevices)
		navigator.mediaDevices.getUserMedia = async () => {
			add({ kind: 'microphone-request' })
			await window.reportVoiceEntryMicAttempt()
			throw new DOMException('The acceptance probe has no microphone', 'NotAllowedError')
		}
	window.entryTrace = {
		mark: (name) => {
			history = []
			prior = ''
			add({ kind: 'mark', name })
			capture()
		},
		take: () => {
			capture()
			return history
		},
	}
}

async function setup(width) {
	const context = await browser.newContext({
		serviceWorkers: 'block',
		locale: 'zh-CN',
		viewport: { width, height: 800 },
		isMobile: true,
		hasTouch: true,
	})
	await context.exposeBinding('reportVoiceEntryMicAttempt', () => {
		mediaCalls++
	})
	await context.addInitScript(runtime, { storageKey })
	let delayed = null
	await context.route('**/*', async (route) => {
		const url = new URL(route.request().url())
		if (url.origin !== base) {
			outside++
			return route.abort()
		}
		if (delayed && url.pathname === delayed.asset) {
			delayed.hits++
			await new Promise((finish) => setTimeout(finish, delayed.ms))
		}
		return route.continue()
	})
	await context.routeWebSocket(
		(url) => url.host !== new URL(base).host,
		(ws) => {
			outside++
			ws.close()
		},
	)
	const page = await context.newPage()
	page.setDefaultTimeout(4500)
	page.on('pageerror', (err) => errors.push(err.name))
	const net = []
	page.on('response', (res) => {
		const pathname = new URL(res.url()).pathname
		if (pathname.startsWith('/assets/') || pathname.startsWith('/api/v2/')) {
			if (net.length < 110) net.push({ pathname, status: res.status() })
		}
	})
	page.on('requestfailed', (req) => {
		const pathname = new URL(req.url()).pathname
		if (net.length < 110) net.push({ pathname, failed: req.failure()?.errorText })
	})
	const launch = page.getByRole('button', { name: /^(语音控制|Voice control)$/ })
	const panel = page.locator('dialog.voice-unit')
	const settings = panel.getByRole('button', { name: /^(语音设置|Voice settings)$/ })
	const tap = (target) => target.tap()
	const signIn = async () => {
		await page.goto(base + '/drive')
		await page.locator('input[autocomplete=username]').fill('mapper')
		await page.locator('input[autocomplete=current-password]').fill(password)
		const login = page.waitForResponse(
			(response) =>
				new URL(response.url()).pathname === '/api/v2/login' && response.request().method() === 'POST',
		)
		await tap(page.getByRole('button', { name: /^(登录|Sign in)$/ }))
		assert.equal((await login).status(), 200)
	}
	const earlyTap = async () => {
		const touch = await context.newCDPSession(page)
		try {
			const anchor = await page.waitForFunction(
				() => {
					const control = document.querySelector(
						'button[aria-label="语音控制"],button[aria-label="Voice control"]',
					)
					if (!control || control.disabled || control.getAttribute('aria-expanded') !== 'false') return
					const box = control.getBoundingClientRect()
					const x = box.x + box.width / 2,
						y = box.y + box.height / 2
					if (!document.elementFromPoint(x, y)?.closest('button')?.isSameNode(control)) return
					return { x, y }
				},
				null,
				{ polling: 'raf', timeout: 4500 },
			)
			const point = await anchor.jsonValue()
			await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] })
			await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
		} finally {
			await touch.detach()
		}
	}
	const openSettings = async (label, action, opener = 'normal') => {
		const row = { label, width, opener, delay: delayed && { kind: delayed.kind, ms: delayed.ms } }
		steps.push(row)
		try {
			await action()
			if (opener === 'kept') {
				await expect(launch).toHaveAttribute('aria-expanded', 'true', { timeout: 2500 })
				await expect(settings).toHaveAttribute('aria-expanded', 'false', { timeout: 2500 })
			} else if (opener === 'earliest') await earlyTap()
			else await tap(launch)
			await tap(settings)
			await expect(settings).toHaveAttribute('aria-expanded', 'true', { timeout: 2500 })
			row.passed = true
		} catch (error) {
			row.passed = false
			row.failure = String(error.message).split('\n').slice(0, 4)
			row.net = [...net]
			row.layout = await page
				.evaluate(() => ({
					rootChildren: document.getElementById('app')?.childElementCount,
					signInFields: document.querySelectorAll('input[autocomplete=username]').length,
					main: !!document.querySelector('main'),
					stage: document.querySelector('.stage')?.textContent?.trim().slice(0, 60),
					appNotice: document.querySelector('.stage[role=alert]')?.textContent?.trim().slice(0, 60),
				}))
				.catch(() => undefined)
		} finally {
			row.delayedHits = delayed?.hits ?? 0
			row.trace = await page.evaluate(() => window.entryTrace?.take()).catch(() => undefined)
			row.reachedDrive = new URL(page.url()).pathname === '/drive'
		}
	}
	const typeNote = async () => {
		await tap(settings)
		await panel.getByRole('textbox', { name: /^(输入指令|Type a command)$/ }).fill('打开笔记 ' + title)
		await tap(panel.getByRole('button', { name: /^(执行指令|Run command)$/ }))
		await page.waitForURL(base + notePath)
	}
	const delay = (kind, ms) => {
		delayed = kind ? { kind, asset: kind === 'JS' ? js : css, ms, hits: 0 } : null
	}
	return { page, context, openSettings, signIn, typeNote, delay }
}

try {
	const normal = await setup(390)
	await normal.openSettings('login-deep-link', normal.signIn)
	for (let i = 0; i < 6 && steps.at(-1).passed; i++) {
		await normal.typeNote()
		await normal.openSettings('typed-note-then-document-drive-' + (i + 1), () =>
			normal.page.goto(base + '/drive'),
		)
		if (!steps.at(-1).passed) break
	}
	if (steps.at(-1).passed) {
		await normal.typeNote()
		await normal.openSettings(
			'typed-note-then-browser-back',
			async () => {
				await normal.page.goBack()
				await normal.page.evaluate(() => window.entryTrace.mark('browser-back'))
			},
			'kept',
		)
	}
	for (let i = 0; i < 3 && steps.at(-1).passed; i++) {
		await normal.typeNote()
		await normal.openSettings(
			'typed-note-then-document-drive-first-frame-' + (i + 1),
			() => normal.page.goto(base + '/drive'),
			'earliest',
		)
	}
	await normal.context.close()

	const delayed = await setup(320)
	delayed.delay('JS', 480)
	await delayed.openSettings('login-deep-link-slow-panel-js', delayed.signIn)
	if (steps.at(-1).passed) {
		await delayed.typeNote()
		delayed.delay('CSS', 480)
		await delayed.openSettings(
			'typed-note-then-document-drive-slow-panel-css',
			() => delayed.page.goto(base + '/drive'),
			'earliest',
		)
	}
	await delayed.context.close()
	assert.equal(steps.length, 13)
	assert.deepEqual(
		steps.filter(({ passed, reachedDrive }) => !passed || !reachedDrive).map(({ label }) => label),
		[],
	)
	for (const step of steps) {
		const trustedTouch = (target) =>
			step.trace.filter(
				(event) =>
					event.kind === 'click' && event.target === target && event.trusted && event.pointer === 'touch',
			)
		assert.equal(trustedTouch('launcher').length, step.opener === 'kept' ? 0 : 1, step.label)
		assert.equal(trustedTouch('settings').length, 1, step.label)
	}
	assert.ok(steps.filter((step) => step.delay).every(({ delayedHits }) => delayedHits === 1))
	assert.deepEqual(errors, [])
	assert.equal(outside, 0)
	assert.equal(mediaCalls, 0)
	console.log('Validated touch entry', steps.length, 'times without requesting microphone access')
} finally {
	writeFileSync(join(out, 'checks.json'), JSON.stringify({ steps, errors, outside, mediaCalls }, null, 2))
	await browser.close()
}
