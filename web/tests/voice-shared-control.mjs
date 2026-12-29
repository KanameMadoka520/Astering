import assert from 'node:assert/strict'
import { expect as defaults } from '@playwright/test'

// The only external service allowed by the isolated backend is the private
// WSS fixture. It deliberately sends the wrong page in every partial caption.
export async function sharedControl({ page, panel, site, shared, zh, click, stats, shot }) {
	const expect = defaults.configure({ timeout: 13000 })
	const trigger = page.getByRole('button', { name: zh ? '语音控制' : 'Voice control', exact: true })
	const button = (primary, local) => panel.getByRole('button', { name: zh ? local : primary, exact: true })
	const settings = button('Voice settings', '语音设置')
	const close = button('Close voice panel', '关闭语音面板')
	const choice = panel.getByRole('combobox', { name: zh ? '语音识别' : 'Speech recognition', exact: true })
	const mode = panel.locator('.v-mode button')
	const review = panel.locator('[data-review-first]')
	const pin = panel.locator('[data-remember-speech]')
	const reload = async () => {
		await click(close)
		await page.reload()
		await open()
		assert.deepEqual(await state(), [])
		assert.equal((await stats()).sockets, 0)
	}
	const state = () => page.evaluate(() => window.tracks.map((t) => t.readyState))
	const tone = (on) =>
		page.evaluate(
			(value) => {
				window.voiceLevel.value = value
			},
			on ? 0.46 : 0,
		)
	const writes = []
	const pages = []
	page.on('request', (req) => {
		const url = new URL(req.url())
		if (req.method() !== 'GET' && /\/api\/v2\/(ai|notes|projects|tasks)(\/|$)/.test(url.pathname))
			writes.push(url.pathname)
	})
	async function open() {
		await click(trigger)
		await expect(panel).toBeVisible()
		await expect(mode.first()).toBeVisible()
		if (!(await choice.isVisible())) await click(settings)
		await expect(choice).toBeEnabled()
	}
	async function start(index) {
		await click(panel.locator('.v-start'))
		await expect.poll(state).toEqual([...Array(index - 1).fill('ended'), 'live'])
		await expect(panel.locator('.v-stop')).toBeVisible()
	}
	async function phrase(n) {
		const start = (await stats()).bytes
		await tone(true)
		await expect
			.poll(async () => (await stats()).bytes - start, { intervals: [70, 90, 90, 90, 100] })
			.toBeGreaterThan(21000)
		await tone(false)
		assert.equal((await stats()).finals, n - 1)
	}
	async function turn(n, path) {
		await phrase(n)
		await expect.poll(async () => (await stats()).finals).toEqual(n)
		await expect(page).toHaveURL(site + path)
		await expect.poll(state).toEqual(['ended', 'live'])
		assert.equal((await stats()).sockets, 2)
	}
	await expect(trigger).toBeVisible()
	await page.goto(site + '/user/settings/ai?tab=transcription')
	await click(page.locator('[data-voice-settings]'))
	await expect(choice).toBeFocused()
	await expect(choice).toBeEnabled()
	assert.deepEqual(await state(), [])
	assert.equal((await stats()).sockets, 0)
	// No site worker. A configured personal default must not opt in the
	// voice-control microphone. Choosing a grant lasts for this login.
	await expect(choice).toHaveValue('')
	await expect(panel.locator('.v-start')).toHaveCount(0)
	const advertised = choice.locator('option').filter({ hasText: 'gpt-live-transcribe' })
	await expect(advertised).toHaveCount(1)
	const selected = await advertised.getAttribute('value')
	assert.deepEqual(JSON.parse(selected), [shared, 'gpt-live-transcribe', 24000, true])
	await choice.selectOption(selected)
	await expect(pin).not.toBeChecked()
	await click(close)
	await open()
	await expect(choice).toHaveValue(selected)
	await reload()
	await expect(choice).toHaveValue('')
	await choice.selectOption(selected)
	await click(pin)
	await reload()
	await expect(choice).toHaveValue(selected)
	await expect(pin).toBeChecked()
	await shot('pin')
	const personal = await choice
		.locator('option')
		.filter({ hasText: 'gpt-realtime-whisper' })
		.getAttribute('value')
	await choice.selectOption(personal)
	await expect(pin).not.toBeChecked()
	await reload()
	await expect(choice).toHaveValue('')
	await choice.selectOption(selected)
	await click(pin)
	await click(pin)
	await reload()
	await expect(choice).toHaveValue('')
	await choice.selectOption(selected)
	await click(pin)
	await click(close)
	await page.goto(site + '/drive')
	await open()
	await expect(choice).toHaveValue(selected)
	await expect(pin).toBeChecked()
	assert.deepEqual(await state(), [])
	page.on('framenavigated', (frame) => {
		if (frame === page.mainFrame()) pages.push(new URL(frame.url()).pathname)
	})
	await click(mode.nth(1))
	await start(1)
	await phrase(1)
	// Measure actual consecutive silent input frames instead of a wall-clock sleep.
	const silent = (await stats()).bytes
	await expect.poll(async () => (await stats()).bytes - silent).toBeGreaterThan(60000)
	assert.equal((await stats()).finals, 0)
	await expect(page).toHaveURL(site + '/drive')
	await click(panel.locator('.v-stop'))
	await expect(panel.locator('.v-heard')).toContainText('Open calendar')
	await expect(page).toHaveURL(site + '/drive')
	await expect(page).toHaveURL(site + '/notes')
	await expect.poll(state).toEqual(['ended'])
	await expect.poll(async () => (await stats()).closed).toBe(1)
	await click(close)
	await open()
	await expect(choice).toHaveValue(selected)
	await expect(mode.nth(1)).toHaveAttribute('aria-pressed', 'true')
	assert.deepEqual(await state(), ['ended'])
	assert.equal((await stats()).sockets, 1)
	await shot('manual-reopened')

	await click(mode.nth(2))
	await start(2)
	await turn(2, '/drive')
	await turn(3, '/notes')
	await phrase(4)
	await expect(review).toBeVisible()
	await expect(review).not.toBeChecked()
	await expect.poll(state).toEqual(['ended', 'ended'])
	await expect.poll(async () => (await stats()).closed).toBe(2)
	await expect(choice).toHaveValue(selected)
	await click(review)
	await start(3)
	await phrase(5)
	const approve = panel.locator('[data-approve-command]')
	await expect(approve).toBeVisible()
	await expect(panel.getByRole('textbox', { name: zh ? '输入指令' : 'Type a command' })).toHaveValue(
		'Open calendar',
	)
	await expect.poll(state).toEqual(['ended', 'ended', 'ended'])
	await expect.poll(async () => (await stats()).closed).toBe(3)
	await shot('review')
	await click(button('Cancel', '取消'))
	await expect(approve).toHaveCount(0)
	await expect(page).toHaveURL(site + '/notes')
	await expect.poll(state).toEqual(['ended', 'ended', 'ended'])
	await click(close)
	// Digital silence may be long. An actual track interruption has to
	// terminate capture immediately, with no silent switch to another ASR.
	await open()
	await start(4)
	await expect(panel.getByRole('status')).toContainText(zh ? '等待说话' : 'Ready')
	// stop() changes readyState without dispatching 'ended'. An active
	// AudioWorklet can keep rendering empty channels after this point.
	await page.evaluate(() => window.tracks.at(-1).stop())
	await expect.poll(state).toEqual(['ended', 'ended', 'ended', 'ended'])
	await expect(panel.getByRole('alert')).toBeVisible()
	await expect(panel.locator('.v-stop')).toHaveCount(0)
	await click(close)
	const result = await stats()
	assert.equal(result.interim, 5)
	assert.equal(result.finals, 5)
	assert.equal(result.sockets, 3)
	assert.equal(result.leak, false)
	assert.ok(!result.error)
	assert.deepEqual(writes, [])
	assert.ok(!pages.includes('/calendar'))
	assert.deepEqual(
		pages.filter((path, i) => !i || path !== pages[i - 1]),
		['/notes', '/drive', '/notes'],
	)
	console.error(
		'PASS manual, selected ASR, two turns and settings on one WSS, cancel review keeps microphone off',
	)
	process.stdout.write('revoke\n')
	await open()
	await expect(advertised).toHaveCount(0)
	await expect(panel.locator('.v-start')).toHaveCount(0)
	await reload()
	await expect(panel.locator('.v-start')).toHaveCount(0)
	await expect(advertised).toHaveCount(0)
	await expect(choice.locator('option')).toHaveCount(2)
	await shot('pin-revoked')
	await choice.selectOption(personal)
	await expect(pin).not.toBeChecked()
	await expect(panel.locator('.v-start')).toBeEnabled()
	assert.deepEqual(await state(), [])
	assert.deepEqual(writes, [])
	console.error('PASS external selection, explicit pin across reload, reset, revocation without fallback')
}
