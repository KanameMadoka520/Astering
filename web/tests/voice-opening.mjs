/** Hold only the panel chunk. Capability checks reach the actual site speech worker. */
import assert from 'node:assert/strict'
export async function opening({ page, api, base, width, zh, legacy, expect, shot }) {
	const chunk = process.env.LAB_VOICE_CHUNK
	assert.match(chunk, /^\/assets\/Panel-[\w-]+\.js$/)
	// A choice exists, so an empty catalog can't make this case pass by accident.
	await api('/ai/settings', {
		assistant: 'fixture',
		connections: [
			{
				id: 'fixture',
				name: 'Isolated choice',
				kind: 'chat',
				protocol: 'openai-chat',
				base_url: 'https://fixture.invalid/v1',
				model: 'fixture',
				api_key: 'synthetic',
			},
		],
	})
	const caps = await api('/ai/navigation')
	assert.equal(caps.local, true)
	assert.equal(caps.options, true)
	const trigger = legacy
		? page.locator('[data-navigation-trigger]:visible').first()
		: page.getByRole('button', { name: zh ? '语音控制' : 'Voice control', exact: true })
	const panel = page.locator(legacy ? '[data-navigation-panel]' : 'dialog.voice-unit')
	const command = legacy
		? page.locator('[data-navigation-input]')
		: panel.getByRole('textbox', { name: zh ? '输入指令' : 'Type a command' })
	const record = legacy
		? page.locator('[data-navigation-record]')
		: panel.getByRole('button', { name: zh ? '开始录音' : 'Start recording', exact: true })
	const settings = legacy
		? page.locator('[data-navigation-options] > summary')
		: panel.getByRole('button', { name: zh ? '语音设置' : 'Voice settings' })
	let downloaded = false
	let release
	const held = new Promise((ok) => {
		release = ok
	})
	await page.route(
		(url) => (legacy ? /^\/assets\/NavigationPanel-[\w-]+\.js$/.test(url.pathname) : url.pathname === chunk),
		async (route) => {
			downloaded = true
			await held
			await route.continue()
		},
	)
	const calls = { availability: 0, connections: 0, aliases: 0, live: 0, submitted: 0 }
	const paths = {
		'/api/v2/ai/navigation': 'availability',
		'/api/v2/ai/navigation/options': 'connections',
		'/api/v2/ai/navigation/aliases': 'aliases',
		'/api/v2/notes/live-connections': 'live',
	}
	page.on('request', (req) => {
		const path = new URL(req.url()).pathname
		if (Object.hasOwn(paths, path)) calls[paths[path]]++
		if (path.startsWith('/api/v2/ai/navigation/') && req.method() !== 'GET') calls.submitted++
	})
	await page.addInitScript(() => {
		window.micRequested = 0
		if (navigator.mediaDevices)
			navigator.mediaDevices.getUserMedia = async () => {
				window.micRequested++
				throw new Error('test microphone not allowed')
			}
	})
	await page.goto(base + '/', { waitUntil: 'domcontentloaded' })
	await expect(trigger).toBeVisible()
	assert.equal(calls.availability, 0)
	await trigger.click()
	let parallel = false
	try {
		await expect.poll(() => downloaded).toBe(true)
		await expect
			.poll(() => calls.availability, { timeout: 2400 })
			.toBe(1)
			.then(
				() => {
					parallel = true
				},
				() => {},
			)
		await expect(command).toHaveCount(0)
	} finally {
		release()
	}
	await expect(command).toBeEditable()
	await expect(record).toBeEnabled()
	await shot('voice-available')
	console.log('ready', legacy ? 'legacy' : 'candidate', width, JSON.stringify({ parallel, ...calls }))
	assert.equal(await page.evaluate(() => window.micRequested), 0)
	assert.deepEqual(calls, { availability: 1, connections: 0, aliases: 0, live: 0, submitted: 0 })
	assert.equal(parallel, true)
	await settings.click()
	await expect.poll(() => calls.connections).toBe(1)
	if (!legacy) {
		await expect(panel.locator('[data-command-profile]')).toContainText('fixture')
		await expect(panel.locator('[data-command-profile]')).toHaveValue('')
		assert.equal(calls.live, 0)
		assert.equal(calls.aliases, 0)
		const shortcuts = panel.locator('details').filter({ hasText: zh ? '我的快捷口令' : 'My shortcuts' })
		await shortcuts.locator('summary').click()
		await expect(shortcuts.getByRole('textbox')).toBeEditable()
		assert.equal(calls.aliases, 1)
	}
	await page.keyboard.press('Escape')
	await expect(panel).toBeHidden()
	assert.equal(await page.evaluate(() => window.micRequested), 0)
	assert.equal(calls.submitted, 0)
	console.log('settings', width, JSON.stringify(calls))
	const before = { ...calls }
	for (let index = 1; index < 10; index++) {
		const checked = page.waitForResponse(
			(response) =>
				new URL(response.url()).pathname === '/api/v2/ai/navigation' && response.request().method() === 'GET',
		)
		await trigger.click()
		assert.ok((await checked).ok())
		await expect(record).toBeEnabled()
		await expect(command).toBeEditable()
		await page.keyboard.press('Escape')
		await expect(panel).toBeHidden()
	}
	assert.equal(await page.evaluate(() => window.micRequested), 0)
	assert.deepEqual(calls, { ...before, availability: 10 })
	console.log('PASS ten availability checks, no extra catalogs, submissions or mic requests', width)
}
