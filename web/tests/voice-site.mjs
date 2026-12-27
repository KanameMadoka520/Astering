import assert from 'node:assert/strict'
import { chromium, expect as baseExpect } from '@playwright/test'

const { LAB_ORIGIN: base, LAB_LOGIN, ASTERING_LAB_DIR, WALK_OUTPUT: dir, TEST_VOICE, TEST_SAID } = process.env
assert.ok(/^http:\/\/127\.0\.0\.1:\d+$/.test(base) && LAB_LOGIN)
assert.ok(ASTERING_LAB_DIR && dir.startsWith(ASTERING_LAB_DIR + '/voice-browser-'))
assert.ok(/^\/tmp\/[\w-]+\/voice\.wav$/.test(TEST_VOICE) && TEST_SAID)
const browser = await chromium.launch({
	args: [
		'--use-fake-device-for-media-stream',
		'--use-fake-ui-for-media-stream',
		'--use-file-for-fake-audio-capture=' + TEST_VOICE,
	],
})
const expect = baseExpect.configure({ timeout: 12500 })
const normalize = (s) => s.replace(/[^\p{L}\p{N}]/gu, '')
async function run(width, height) {
	const mobile = width < 600
	const recording = process.env.ASTERING_VOICE_VIDEO === '1'
	const ctx = await browser.newContext({
		locale: 'zh-CN',
		recordVideo: recording ? { dir, size: { width, height } } : undefined,
		timezoneId: 'Asia/Shanghai',
		viewport: { width, height },
		isMobile: mobile,
		hasTouch: mobile,
	})
	const p = await ctx.newPage()
	const clip = p.video()
	const view = async () => {
		if (recording) await p.waitForTimeout(720)
	}
	p.setDefaultTimeout(12500)
	const click = (target) => (mobile ? target.tap() : target.click())
	const panel = p.locator('.voice-unit')
	const open = p.locator('.mast button:has(.lucide-mic)')
	const settings = panel.locator('header button[aria-expanded]')
	const review = panel.locator('[data-review-first]')
	const automatic = panel.locator('[data-auto-site]')
	const approve = panel.locator('[data-approve-command]')
	const command = panel.locator('.v-line input[type=text]')
	const tracks = () => p.evaluate(() => window.tracks.map((t) => t.readyState))
	const errors = [],
		paths = []
	const shot = async (label) => p.screenshot({ path: dir + '/' + width + '-' + label + '.png' })
	let sockets = 0
	try {
		const login = await ctx.request.post(base + '/api/v2/login', {
			data: { username: 'mapper', password: LAB_LOGIN },
		})
		assert.equal(login.status(), 200)
		const profile = await ctx.request.get(base + '/api/v2/user', {
			headers: { Authorization: 'Bearer ' + (await login.json()).token },
		})
		assert.equal(profile.status(), 200)
		const account = await profile.json()
		const lang = account.settings?.language
		const key =
			'astering.ui.person.' + account.id + '.lang.' + (['zh-CN', 'en'].includes(lang) ? lang : 'auto')
		await ctx.addInitScript((key) => {
			localStorage.setItem(key, 'zh-CN')
			window.tracks = []
			const devices = navigator.mediaDevices
			const get = devices.getUserMedia.bind(devices)
			devices.getUserMedia = async (...args) => {
				const stream = await get(...args)
				window.tracks.push(...stream.getAudioTracks())
				return stream
			}
		}, key)
		p.on('pageerror', (e) => errors.push(e.name))
		p.on('request', (req) => {
			const { pathname } = new URL(req.url())
			if (pathname.includes('/ai/')) paths.push(pathname)
		})
		p.on('websocket', (ws) => {
			if (new URL(ws.url()).pathname === '/api/v2/ai/speech/live') sockets++
		})
		await p.goto(base + '/drive')
		await click(open)
		await click(settings)
		await expect(review).not.toBeChecked()
		await expect(automatic).not.toBeChecked()
		await click(review)
		await click(automatic)
		await expect(review).toBeChecked()
		await expect(automatic).toBeChecked()
		assert.deepEqual(await tracks(), [])
		await shot('options')
		await view()
		await p.reload()
		await expect(open).toBeEnabled()
		assert.deepEqual(await tracks(), [])
		await click(open)
		await expect(panel.locator('.v-stop')).toBeVisible()
		await expect(approve).toBeEnabled()
		assert.equal(new URL(p.url()).pathname, '/drive')
		assert.deepEqual(await tracks(), ['ended'])
		assert.equal(normalize(await command.inputValue()), normalize(TEST_SAID))
		assert.ok(!paths.some((path) => path.endsWith('/intent')))
		await shot('review')
		await view()
		await click(panel.getByRole('button', { name: '取消', exact: true }))
		await expect(command).toHaveValue('')
		await click(settings)
		await expect(review).toBeChecked()
		await expect(automatic).toBeChecked()
		await click(automatic)
		await click(settings)
		await click(panel.locator('.v-mode button').nth(2))
		await click(panel.locator('.v-start'))
		await expect(approve).toBeEnabled()
		assert.deepEqual(await tracks(), ['ended', 'ended'])
		assert.equal(normalize(await command.inputValue()), normalize(TEST_SAID))
		assert.equal(new URL(p.url()).pathname, '/drive')
		assert.ok(!paths.some((path) => path.endsWith('/intent')))
		await view()
		const confirmed = performance.now()
		await click(approve)
		await expect(p).toHaveURL(base + '/notes')
		await expect.poll(tracks).toEqual(['ended', 'ended', 'live'])
		await click(panel.locator('.v-stop'))
		await expect.poll(tracks).toEqual(['ended', 'ended', 'ended'])
		await expect(p.locator('.notebook')).toBeVisible()
		const ready = Math.round(performance.now() - confirmed)
		if (recording) {
			await view()
			await click(panel.locator('header .icon-key').last())
			await expect(panel).not.toBeVisible()
			await view()
		}
		await shot('done')
		assert.equal(await p.evaluate(() => document.documentElement.scrollWidth > innerWidth), false)
		assert.deepEqual(errors, [])
		assert.ok(!paths.some((path) => path.endsWith('/intent')))
		assert.ok(sockets >= 2)
		console.log(
			width,
			'PASS auto opt-in, review, cancel, confirm, resume, stop',
			sockets,
			'navigation WS · click to notes visible, including mic restart & stop, ms',
			ready,
		)
	} catch (e) {
		await shot('failure')
		console.error(
			width,
			'page errors',
			errors,
			'voice requests',
			paths,
			'ws',
			sockets,
			'tracks',
			await tracks(),
		)
		throw e
	} finally {
		await ctx.close()
		if (clip) {
			await clip.saveAs(dir + '/voice-' + width + '.webm')
			await clip.delete()
		}
	}
}
try {
	for (const [w, h] of [
		[1366, 820],
		[390, 844],
		[320, 640],
	])
		await run(w, h)
} finally {
	await browser.close()
}
