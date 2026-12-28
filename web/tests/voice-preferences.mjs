import assert from 'node:assert/strict'

// Mirrors .81 voice-navigation:623. Typed commands exercise navigation
// without asking for the microphone or a remote model.
export async function voicePreferences({ page, api, base, width, zh, legacy, expect, inside, shot }) {
	const panel = page.locator(legacy ? '[data-navigation-panel]' : 'dialog.voice-unit')
	const field = legacy
		? page.locator('[data-navigation-input]')
		: panel.getByRole('textbox', { name: zh ? '输入指令' : 'Type a command' })
	const trigger = legacy
		? page.locator('[data-navigation-trigger]:visible').first()
		: page.getByRole('button', { name: zh ? '语音控制' : 'Voice control', exact: true })
	const composer = page
		.locator(legacy ? '#main-content .composer textarea' : '#main-content .ar-composer textarea:visible')
		.first()
	const tap = (button) => (width < 840 ? button.tap() : button.click())
	const draft = 'Draft for this conversation'
	let documents = 0
	const unexpected = []
	page.on('request', (req) => {
		if (req.resourceType() === 'document') documents++
		const { pathname } = new URL(req.url())
		if (
			req.method() !== 'GET' &&
			/\/ai\/(?:chats|runs|navigation|preferences|conversations)(?:\/|$)/.test(pathname)
		)
			unexpected.push(req.method() + ' ' + pathname)
	})
	page.on('websocket', (ws) => {
		if (ws.url().includes('/speech/')) unexpected.push('microphone')
	})
	async function command(words) {
		if (!(await panel.isVisible())) {
			if (!legacy && !(await trigger.isVisible())) {
				await page.evaluate(() => document.activeElement?.blur())
				await page.keyboard.press('Alt+j')
			} else await tap(trigger)
		}
		await expect(panel).toBeVisible()
		if (!legacy && !(await field.isVisible())) {
			const expand = panel.getByRole('button', { name: zh ? '展开' : 'Expand', exact: true })
			if (await expand.isVisible()) await tap(expand)
		}
		await inside(field, width, 'Voice entry')
		await field.fill(words)
		await field.press('Enter')
	}
	const chat =
		!legacy && width !== 1440 ? await api('/ai/conversations', { title: 'Private context' }) : undefined
	const project = chat ? (await api('/projects', { title: 'Private project' })).id : undefined
	if (chat) assert.ok(project && chat.id)
	await page.goto(base + '/ai')
	await composer.fill(draft)
	const initial = documents
	const heading = page.locator(legacy ? '#main-content .assistant-heading' : '#main-content .ar-composer')
	assert.ok(await heading.evaluate((el) => el.scrollWidth - el.clientWidth < 3))
	await command('打开阿罗娜的场景与偏好')
	const preferences = page.locator(legacy ? '.assistant-preferences[open]' : 'dialog.ar-scenarios[open]')
	await expect(preferences).toBeVisible()
	const close = preferences.locator(legacy ? '.close-button' : 'header button.icon-key').first()
	await inside(close, width, 'Close preferences')
	await shot('voice-preferences')
	await tap(close)
	await expect(preferences).toHaveCount(0)
	await expect(page).toHaveURL((url) => !url.searchParams.has('panel'))
	await expect(composer).toHaveValue(draft)
	await command('Show my notes')
	await expect(page).toHaveURL((url) => url.pathname === '/notes')
	await command('Open Arona')
	await expect(page).toHaveURL((url) => url.pathname === '/ai')
	await expect(composer).toHaveValue(draft)
	assert.equal(documents, initial)
	assert.deepEqual(unexpected, [])
	await shot('voice-return')
	if (!chat) return
	// Unlike a fresh chat, a draft in a saved conversation also has an
	// explicit identity and project. Opening the editor must not lose either.
	const address = base + '/ai?chat=' + chat.id + '&project=' + project
	await page.goto(address + '&unused=drop#private')
	await expect(page.locator('#main-content [data-voice-chat="' + chat.id + '"]')).toBeVisible()
	await composer.fill(draft + ' #2')
	await command('Show my assistant preferences')
	await expect(preferences).toBeVisible()
	const target = new URL(page.url())
	assert.equal(target.searchParams.get('chat'), chat.id)
	assert.equal(target.searchParams.get('project'), String(project))
	assert.equal(target.hash, '')
	assert.deepEqual([...target.searchParams.keys()].sort(), ['chat', 'panel', 'project'])
	await tap(close)
	await expect(preferences).toHaveCount(0)
	await expect(page).toHaveURL(address)
	await expect(composer).toHaveValue(draft + ' #2')
	assert.equal(documents, initial + 1)
	assert.deepEqual(unexpected, [])
	await shot('voice-return-existing')
}
