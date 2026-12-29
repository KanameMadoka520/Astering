import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect as baseExpect } from '@playwright/test'
import {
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

const expect = baseExpect.configure({ timeout: 12_000 })
const mode = process.env.ARONA_PRIVATE_MODE
assert.ok(mode?.endsWith('/peer/mode'))
const context = await browser.newContext({
	baseURL: base,
	locale: 'en',
	viewport: { width: 320, height: 680 },
	serviceWorkers: 'block',
	hasTouch: true,
	isMobile: engine !== 'firefox',
})
const issues = []
const button = (where, name) => where.getByRole('button', { name, exact: true })
await sameOrigin(context, issues)
await context.routeWebSocket(
	(url) => url.host !== new URL(base).host,
	(socket) => {
		issues.push('external socket')
		void socket.close()
	},
)
await context.addInitScript(() => {
	const voices = [
		{ lang: 'en-US', default: true, localService: false },
		{ lang: 'en-US', default: false, localService: true },
	]
	const state = (window.replyPlayback = { spoken: [], stopped: 0 })
	Object.defineProperty(window, 'speechSynthesis', {
		value: {
			getVoices: () => voices,
			speak: ({ text, voice }) => state.spoken.push({ text, local: voice.localService }),
			cancel: () => state.stopped++,
		},
	})
	window.SpeechSynthesisUtterance = class {
		constructor(text) {
			this.text = text
		}
	}
})
const page = await context.newPage()
page.setDefaultTimeout(12_000)
page.on('pageerror', (err) => issues.push(err.name))
await english(page, users[0].uid)
const launcher = button(page, 'Open Arona panel')
const dock = page.getByRole('dialog', { name: 'Arona panel', exact: true })
const voice = page.getByRole('dialog', { name: 'Dictation', exact: true })
const read = voice.getByLabel('Read new replies in the open chat using a device voice')
const editor = dock.locator('.ar-composer textarea')
const stop = button(dock, 'Stop reading')
const playback = () => page.evaluate(() => window.replyPlayback)

try {
	const headers = await login(context, users[0])
	await page.goto('/drive')
	const form = page.locator('input[autocomplete=username]')
	await form.or(launcher).waitFor()
	if (await form.isVisible()) {
		await form.fill(users[0].username)
		await page.locator('#password').fill(users[0].password)
		await page.locator('button[type=submit]').click()
	}
	await launcher.click()
	await button(dock, 'Dictate').click()
	const options = button(voice, 'Voice settings')
	await expect(options).toBeEnabled()
	if ((await options.getAttribute('aria-expanded')) !== 'true') await options.click()
	await expect(voice.getByLabel('Speech recognition')).toBeVisible()
	await expect(read).toBeVisible()
	await expect(read).not.toBeChecked()
	await read.check()
	await button(voice, 'Close voice panel').click()
	await expect(voice).toBeHidden()

	async function send(prompt, start) {
		await editor.fill(prompt)
		const [sent] = await Promise.all([
			page.waitForResponse((r) => r.request().method() === 'POST' && r.url().endsWith('/messages')),
			button(dock, 'Send').click(),
		])
		assert.equal(sent.status(), 201)
		const path = new URL(sent.url()).pathname.replace(/\/messages$/, '')
		assert.ok(path.startsWith(chats + '/'))
		const status = async () => {
			const details = await context.request.get(path, { headers })
			assert.equal(details.status(), 200)
			return (await details.json()).turns.at(-1).status
		}
		await expect(dock.getByText(start, { exact: true }).last()).toBeVisible()
		assert.equal(await status(), 'running')
		return status
	}

	const first = await send('Read the open reply when it is finished.', 'The open reply is underway.')
	assert.deepEqual(await playback(), { spoken: [], stopped: 0 })
	await writeFile(mode, 'release-open')
	await expect.poll(first).toBe('completed')
	const spoken = { text: 'The open reply is underway. View the report.', local: true }
	await expect.poll(playback).toEqual({ spoken: [spoken], stopped: 0 })
	await stop.click()
	await expect.poll(playback).toEqual({ spoken: [spoken], stopped: 1 })
	await button(dock, 'Read reply aloud').click()
	await expect.poll(playback).toEqual({ spoken: [spoken, spoken], stopped: 1 })
	await button(dock, 'Minimize').click()
	await expect.poll(playback).toEqual({ spoken: [spoken, spoken], stopped: 2 })
	await expect(dock).toBeHidden()
	await launcher.click()
	await expect(button(dock, 'Read reply aloud')).toBeVisible()
	assert.deepEqual(await playback(), { spoken: [spoken, spoken], stopped: 2 })

	const second = await send('Finish this reply with the panel closed.', 'The hidden reply is underway.')
	await button(dock, 'Minimize').click()
	await expect(dock).toBeHidden()
	const early = process.env.ARONA_REOPEN_STREAM === '1'
	if (early) {
		await launcher.click()
		await expect(dock).toBeVisible()
		assert.equal(await second(), 'running')
	}
	await writeFile(mode, 'release-hidden')
	await expect.poll(second).toBe('completed')
	if (!early) await launcher.click()
	await expect(dock.getByText('The hidden reply is underway.', { exact: true }).last()).toBeVisible()
	await expect(button(dock, 'Read reply aloud')).toHaveCount(2)
	assert.deepEqual(await playback(), { spoken: [spoken, spoken], stopped: 2 })
	assert.deepEqual(issues, [])
	const playbackButtons = button(dock, 'Read reply aloud')
	await expect(playbackButtons.last()).toBeInViewport()
	await page.screenshot({ path: join(evidence, 'aloud-reopen-320.png') })
	await playbackButtons.last().click()
	await expect.poll(async () => (await playback()).spoken.length).toBe(3)
	await stop.click()
	await expect.poll(async () => (await playback()).stopped).toBe(3)
	await button(dock, 'First turn').click()
	const firstPrompt = dock.getByRole('article', { name: 'Turn 1', exact: true }).locator('.ar-user')
	await expect(firstPrompt).toBeInViewport()
	await button(dock, 'Minimize').click()
	await expect(dock).toBeHidden()
	await launcher.click()
	await expect(firstPrompt).toBeInViewport()
	await expect(playbackButtons.last()).not.toBeInViewport()
	await button(dock, 'Latest turn').click()
	await expect(playbackButtons.last()).toBeInViewport()
	assert.equal((await playback()).spoken.length, 3)
	console.log(
		'PASS manual playback stays available and earlier reading position survives a second minimize',
		early ? 'reopened before completion' : 'reopened after completion',
	)
	console.log(
		'PASS real SSE final only, local voice and clean text, stop and replay, minimized final stays silent',
		engine,
	)
} catch (error) {
	console.log(
		'Rendering state',
		await dock
			.evaluate((el) => ({
				spoken: window.replyPlayback.spoken.length,
				viewport: [...el.querySelectorAll('.ar-viewport')].map((n) => [
					n.clientHeight,
					n.scrollTop,
					n.scrollHeight,
				]),
				records: [...el.querySelectorAll('.ar-tape article')].map((n) => ({
					index: n.dataset.index,
					labels: [...n.querySelectorAll('button')]
						.map((b) => b.getAttribute('aria-label'))
						.filter(Boolean)
						.join(','),
					active: n.querySelector('.ar-byline b')?.textContent,
					formatted: n.querySelectorAll('.ar-content').length,
				})),
			}))
			.catch(() => undefined),
		issues,
	)
	await page.screenshot({ path: join(evidence, 'aloud-failure.png') }).catch(() => {})
	throw error
} finally {
	await writeFile(mode, 'finish')
	await browser.close()
}
