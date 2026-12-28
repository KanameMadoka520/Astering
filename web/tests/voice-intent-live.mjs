// Real browser, Rust and TLS protocol. No speech or conversation provider.
import assert from 'node:assert/strict'
import { access, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect as baseExpect } from '@playwright/test'
import { api, base, browser, engine, english, evidence, login, sameOrigin, users } from './arona-flow-lab.mjs'

const expect = baseExpect.configure({ timeout: 11000 })
const width = Number(process.env.VOICE_WIDTH)
const release = process.env.VOICE_RELEASE
assert.ok(release?.endsWith('/peer/mode') && [320, 390, 1440].includes(width))
const mobile = width < 500
const reached = (stage) =>
	expect
		.poll(() =>
			access(release + '.' + stage).then(
				() => true,
				() => false,
			),
		)
		.toBe(true)
const context = await browser.newContext({
	baseURL: base,
	locale: 'en',
	viewport: { width, height: mobile ? 800 : 900 },
	isMobile: mobile && engine !== 'firefox',
	hasTouch: mobile,
	serviceWorkers: 'block',
})
const page = await context.newPage()
page.setDefaultTimeout(12800)
const issues = [],
	seen = []
await sameOrigin(context, issues)
await english(page, users[0].uid)
let documents = 0
page.on('pageerror', (error) => issues.push(error.name))
const intent = api + '/ai/navigation/intent'
page.on('request', (req) => {
	const u = new URL(req.url())
	if (req.resourceType() === 'document') documents++
	if (u.pathname === intent) {
		const data = req.postDataJSON()
		seen.push(data)
		if (data.method !== 'assistant' || data.connection_id !== 'navigation' || data.profile_id !== 'custom-1')
			issues.push('wrong model binding')
		if (/private-fixture|\/notes\/|https?:|note_id|project_id/.test(req.postData()))
			issues.push('private reference in payload')
	}
	if (
		u.pathname.includes('/speech/') ||
		(req.method() !== 'GET' && u.pathname.startsWith(api + '/ai/') && u.pathname !== intent)
	)
		issues.push('unexpected API')
})
const shot = (name) =>
	page.screenshot({ path: join(evidence, width + '-' + name + '.png'), animations: 'disabled' })
const panel = page.locator('dialog.voice-unit')
const field = panel.getByRole('textbox', { name: 'Type a command', exact: true })
const trigger = page.getByRole('button', { name: 'Voice control', exact: true })
const settings = panel.getByRole('button', { name: 'Voice settings', exact: true })
const profile = panel.locator('[data-command-profile]')
async function show() {
	if (!(await panel.isVisible())) await (mobile ? trigger.tap() : trigger.click())
	await expect(panel).toBeVisible()
	if (
		!(await field.isVisible()) &&
		(await panel.getByRole('button', { name: 'Expand', exact: true }).isVisible())
	)
		await panel.getByRole('button', { name: 'Expand', exact: true }).click()
	await expect(field).toBeEditable()
}
async function send(words) {
	await show()
	await field.fill(words)
	await field.press('Enter')
}
async function close() {
	await page.keyboard.press('Escape')
	await expect(panel).toHaveCount(0)
}
const route = (path) => expect(page).toHaveURL((url) => url.pathname === path)
const receipt = async (words, path) => {
	await send(words)
	await route(path)
	await expect(panel.locator('.v-heard')).toContainText(words)
	await expect(field).toBeEditable()
}
const post = async (text) => {
	const response = page.waitForResponse((res) => new URL(res.url()).pathname === intent)
	await send(text)
	const result = await response
	assert.equal(result.status(), 200)
	return result.json()
}
try {
	const headers = await login(context, users[0])
	const request = async (path, data) => {
		const res = await context.request.fetch(api + path, { method: data ? 'POST' : 'GET', headers, data })
		assert.ok(res.ok(), path + ' ' + res.status())
		return res.json()
	}
	const created = []
	for (const [name, pinned] of [
		['one', true],
		['two', false],
	]) {
		created.push(
			await request('/notes', { title: 'private-fixture ' + name, content: 'private-fixture text', pinned }),
		)
	}
	const target = '/notes/' + created[1].id
	const verifyNoRecall = async () => {
		assert.ok(
			await page.evaluate(
				() =>
					!Object.entries(localStorage).some(
						([k, v]) =>
							k.includes('voice-control') && /private-fixture|earlier|that thing|Open automations/.test(v),
					),
			),
		)
	}
	await page.goto('/')
	await show()
	if (!(await profile.isVisible())) await settings.click()
	await expect(profile).toHaveValue('')
	await profile.selectOption({ label: 'Quick turns · swift-classifier' })
	await panel.locator('.v-mode button').last().click()
	await shot('independent-model')
	for (const [words, path] of [
		['Open notes', '/notes'],
		['Open drive', '/drive'],
		['Open notes', '/notes'],
		['Open automations', '/automations'],
		['Open notes', '/notes'],
	])
		await receipt(words, path)
	assert.equal(seen.length, 0)
	const query = 'Where did I put that thing?'
	assert.equal((await post(query)).intent.page, 'calendar')
	await route('/calendar')
	assert.equal(seen[0].recent.length, 4)
	assert.equal(seen[0].surface, 'notes')
	await close()
	await show()
	assert.equal((await post(query)).intent.page, 'calendar')
	assert.equal(seen[1].recent?.length ?? 0, 0)
	await expect(field).toBeEditable()
	await close()
	console.log(
		'PASS explicit fast profile, default conversation untouched, five local moves, bounded history, new panel empty',
	)
	await receipt('打开笔记里的第二篇', target)
	await expect(page.locator('.article textarea')).toHaveValue('private-fixture text')
	await receipt('Open drive', '/drive')
	const reference = await post('Where did I see that earlier?')
	assert.equal(reference.intent.reference, 1)
	await route(target)
	await expect(page.locator('.article textarea')).toHaveValue('private-fixture text')
	await verifyNoRecall()
	await close()
	await send('回到刚才那篇')
	await expect(panel.locator('.v-output')).toContainText(/no match|nothing|previous|history|recent/i)
	assert.equal(seen.length, 3)
	await close()
	const invalid = await post('Where would you take me?')
	assert.equal(invalid.intent.page, 'unknown')
	await expect(field).toBeEditable()
	await route(target)
	await close()
	console.log('PASS reference resolves through local ID, close forgets, invalid model URL rejected')
	const waiting = page.waitForRequest((req) => new URL(req.url()).pathname === intent)
	await writeFile(release, 'wait')
	await send('Where should I go first?')
	await waiting
	await reached('held')
	await expect(panel.getByRole('button', { name: 'Cancel', exact: true })).toBeVisible()
	await close()
	await writeFile(release, 'release')
	await reached('released')
	await route(target)
	const prefs = await request('/ai/preferences')
	const changing = 'What might I need here?'
	await writeFile(release, 'change')
	const oldReply = page.waitForResponse((response) => new URL(response.url()).pathname === intent)
	// A failing assertion before the delayed reply closes this page as well.
	void oldReply.catch(() => {})
	await send(changing)
	await reached('pending')
	const updated = await request('/ai/preferences', {
		revision: prefs.revision,
		default_profile: prefs.default_profile,
		profiles: prefs.profiles.map((p) => ({ ...p, options: { ...p.options, connection_id: 'long-chat' } })),
	})
	assert.equal(updated.profiles[0].options.connection_id, 'long-chat')
	await writeFile(release, 'finish')
	await reached('retired')
	const rejected = await oldReply
	assert.equal(rejected.status(), 503, 'must discard a reply from a replaced template')
	assert.equal((await rejected.json()).detail, 'navigation_unavailable')
	await expect(profile.locator('option:checked')).toHaveText('Previous profile unavailable')
	await expect(field).toHaveValue(changing)
	await route(target)
	await close()
	await show()
	if (!(await profile.isVisible())) await settings.click()
	await expect(profile.locator('option:checked')).toHaveText('Previous profile unavailable')
	await expect(panel.locator('[data-basic-voice]')).toBeInViewport({ ratio: 1 })
	await expect(field).toBeInViewport({ ratio: 1 })
	const button = panel.getByRole('button', { name: 'Run command', exact: true })
	await field.fill(query)
	await field.press('Enter')
	await expect(button).toBeDisabled()
	await expect(field).toHaveAccessibleDescription(/profile changed or is unavailable/)
	await expect(panel.getByRole('alert')).toContainText('Select a profile again')
	await route(target)
	await shot('profile-changed')
	await panel.locator('[data-basic-voice]').click()
	await expect(field).toHaveValue(query)
	await expect(field).toBeFocused()
	await expect(profile).toHaveValue('')
	await expect(button).toBeEnabled()
	await route(target)
	await receipt('Open drive', '/drive')
	await verifyNoRecall()
	assert.equal(documents, 1)
	assert.equal(seen.length, 6)
	assert.deepEqual(issues, [])
	console.log('PASS late response, stale binding refused, explicit basic mode', engine, width)
} catch (e) {
	console.log('interrupted', new URL(page.url()).pathname, seen.length, issues.length)
	await shot('failure').catch(() => {})
	throw e
} finally {
	await browser.close()
}
