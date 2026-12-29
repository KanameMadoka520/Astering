import assert from 'node:assert/strict'
import { rename } from 'node:fs/promises'
import { join } from 'node:path'
import { expect as baseExpect } from '@playwright/test'
import {
	api,
	base,
	browser,
	chats,
	engine,
	english,
	evidence,
	login,
	sameOrigin,
	users,
} from './arona-flow-lab.mjs'
import { microphone } from './arona-voice-rig.mjs'

const expect = baseExpect.configure({ timeout: 12_000 })
const width = engine === 'webkit' ? 390 : 320
const context = await browser.newContext({
	baseURL: base,
	locale: 'en',
	viewport: { width, height: 760 },
	isMobile: true,
	hasTouch: true,
	serviceWorkers: 'block',
})
const page = await context.newPage()
page.setDefaultTimeout(13_000)
const socket = process.env.ARONA_SITE_SOCKET
assert.match(socket, /^\/tmp\/a3-arona-live-[^/]+\/site\/recognize\.sock$/)
const paused = socket + '.paused'
const initial = 'A draft to keep while site recognition reconnects.'
const revised = initial + ' Still editable.'
const issues = []
let phase = 'boot'
const calls = []
const button = (parent, name) => parent.getByRole('button', { name, exact: true })
const panel = page.getByRole('dialog', { name: 'Dictation', exact: true })
const editor = page.locator('.ar-composer textarea')
const source = panel.getByLabel('Speech recognition')
const settings = button(panel, 'Voice settings')
const status = panel.getByRole('status')
const state = () =>
	page.evaluate(() => ({
		tracks: window.recordingRig.tracks.map((track) => track.readyState),
		value: window.siteSockets,
	}))

try {
	await sameOrigin(context, issues)
	await context.routeWebSocket(
		(address) => address.host !== new URL(base).host,
		(ws) => {
			issues.push('external WebSocket')
			return ws.close()
		},
	)
	page.on('pageerror', (error) => issues.push(error.name))
	page.on('request', (request) => {
		if (request.method() !== 'POST') return
		const path = new URL(request.url()).pathname
		if (
			path.startsWith(api + '/ai/navigation/') ||
			path === api + '/ai/transcribe' ||
			path === api + '/ai/cleanup' ||
			path.endsWith('/messages')
		)
			calls.push(path)
	})
	await english(page, users[0].uid)
	await microphone(page, engine)
	await page.addInitScript((path) => {
		window.siteSockets = []
		const seen = new WeakMap()
		const send = WebSocket.prototype.send
		WebSocket.prototype.send = function (data) {
			if (new URL(this.url).pathname === path) {
				if (!seen.has(this)) {
					const opening = JSON.parse(data)
					const { action, site_engine, turns } = opening
					const row = { action, site_engine, turns, events: [], pcm: 0, closed: false }
					if (Object.hasOwn(opening, 'connection_id')) row.connection_id = opening.connection_id
					seen.set(this, row)
					window.siteSockets.push(row)
					this.addEventListener('close', () => {
						row.closed = true
					})
					this.addEventListener('message', (event) => {
						const { type, code } = JSON.parse(event.data)
						row.events.push(type === 'error' ? code : type)
					})
				} else if (data instanceof ArrayBuffer) seen.get(this).pcm += data.byteLength
			}
			return send.call(this, data)
		}
	}, api + '/ai/speech/live')
	const headers = await login(context, users[0])
	const reserved = await context.request.post(chats, { headers, data: { title: 'Site-only speech' } })
	assert.equal(reserved.status(), 201)
	const chat = (await reserved.json()).id
	const url = `${base}/ai?chat=${chat}`
	await page.goto(url)
	const form = page.locator('input[autocomplete=username]')
	await form.or(editor).first().waitFor()
	if (await form.isVisible()) {
		await form.fill(users[0].username)
		await page.locator('#password').fill(users[0].password)
		await page.locator('button[type=submit]').click()
	}
	phase = 'select the site source'
	await editor.fill(initial)
	await button(page, 'Dictate').tap()
	await expect(settings).toBeEnabled()
	await settings.tap()
	await expect(source).toHaveValue('site/balanced')
	await expect(source.locator('option').filter({ hasText: 'Isolated live recognizer' })).toHaveCount(1)
	await settings.tap()
	await button(panel, 'Continuous').tap()
	phase = 'start with the site socket unavailable'
	await rename(socket, paused)
	try {
		await button(panel, 'Start recording').tap()
		await expect(status).toContainText('Ready')
		await page.evaluate(() => {
			void window.recordingRig.play(0.75)
		})
		await expect.poll(async () => (await state()).tracks).toEqual(['ended'])
		await expect
			.poll(async () => (await state()).value)
			.toEqual([
				{
					action: 'control',
					site_engine: 'balanced',
					turns: true,
					events: ['navigation_unavailable'],
					pcm: 0,
					closed: true,
				},
			])
		await expect(panel.getByRole('alert')).toContainText('Could not finish recognition')
		await expect(editor).toHaveValue(initial)
		await expect(button(panel, 'Start recording')).toBeEnabled()
		await page.screenshot({ path: join(evidence, 'site-only-failure.png') })
	} finally {
		await rename(paused, socket)
	}
	phase = 'retry the restored site socket'
	await editor.fill(revised)
	await button(panel, 'Start recording').tap()
	await expect(status).toContainText('Ready')
	await page.evaluate(() => {
		void window.recordingRig.play(0.75)
	})
	await expect.poll(async () => (await state()).value[1]?.events.includes('ready')).toBe(true)
	await expect.poll(async () => (await state()).value[1]?.pcm).toBeGreaterThan(0)
	await expect.poll(async () => (await state()).tracks).toEqual(['ended', 'live'])
	await button(panel, 'Close voice panel').tap()
	await expect(panel).toBeHidden()
	await expect.poll(async () => (await state()).tracks).toEqual(['ended', 'ended'])
	await expect.poll(async () => (await state()).value.map((row) => row.closed)).toEqual([true, true])
	await expect(editor).toHaveValue(revised)
	const { value } = await state()
	assert.ok(
		value.every(
			(row) =>
				row.action === 'control' &&
				row.site_engine === 'balanced' &&
				row.turns === true &&
				!Object.hasOwn(row, 'connection_id'),
		),
	)
	assert.deepEqual(calls, [])
	assert.deepEqual(issues, [])
	await expect(page).toHaveURL(url)
	const persisted = await context.request.get(`${chats}/${chat}`, { headers })
	assert.equal(persisted.status(), 200)
	assert.deepEqual((await persisted.json()).turns, [])
	await page.screenshot({ path: join(evidence, 'site-only-recovery.png') })
	console.log(
		'PASS site worker loss and recovery retained the explicit site source and sent no cloud audio',
		engine,
		width,
	)
} catch (error) {
	console.log('Site recognition phase:', phase)
	await page.screenshot({ path: join(evidence, 'site-unavailable-failure.png') }).catch(() => {})
	throw error
} finally {
	await browser.close()
}
