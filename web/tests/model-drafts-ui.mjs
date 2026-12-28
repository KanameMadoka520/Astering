import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { chromium, expect, firefox, webkit } from '@playwright/test'

const { base, output, engine, width, password } = JSON.parse(readFileSync(0, 'utf8'))
assert.match(base, /^http:\/\/127\.0\.0\.1:[0-9]+$/)
const zh = width === 320
const owner = zh ? 'mapper' : 'reader'
const viewer = zh ? 'reader' : 'mapper'
const locale = zh ? 'zh-CN' : 'en'
const text = (chinese, english) => (zh ? chinese : english)
const errors = []
const browser = await { chromium, firefox, webkit }[engine].launch({
	executablePath: process.env.BROWSER_PATH,
})
const context = await browser.newContext({
	viewport: { width, height: 800 },
	locale,
	hasTouch: true,
	serviceWorkers: 'block',
})
await context.route('**/*', (route) => {
	if (new URL(route.request().url()).origin === base) return route.continue()
	errors.push('external browser request')
	return route.abort()
})
await context.routeWebSocket(
	(url) => url.host !== new URL(base).host,
	(socket) => {
		errors.push('external browser socket')
		void socket.close()
	},
)
const page = await context.newPage()
const editor = page.locator('dialog[open]')
const field = (name) => editor.locator(`[name=${name}]`)
const keep = editor.locator('[data-keep-connection]')
const confirm = editor.locator('[data-confirm-keep]')
const drafts = page.locator('[data-connection-drafts]')
const pending = (title) => drafts.locator('[data-connection-draft]').filter({ hasText: title })
const assistant = page.locator('[data-default-role=assistant]')
const speech = page.locator('[data-default-role=transcription]')
const entry = (id) => page.locator(`[data-arona-connection="${id}"]`)
const saveButton = editor.locator('[data-connection-save]')
const chatTitle = 'Saved language connection'
const voiceTitle = 'Saved speech connection'
const parkedTitle = 'Unfinished language draft'
const ordinaryURL = 'https://language.example.invalid/workspaces/dev@lab/v1'
const fixtureKey = randomUUID()
const observe = (method) =>
	page.waitForResponse(
		(response) => response.url().endsWith('/api/v2/ai/settings') && response.request().method() === method,
	)
page.setDefaultTimeout(13_000)
page.on('pageerror', (err) => errors.push(err.name))

async function signIn(name) {
	await page.locator('input[autocomplete=username]').fill(name)
	await page.locator('#password').fill(password)
	await page.locator('button[type=submit]').click()
	await expect(page.locator('input[autocomplete=username]')).toHaveCount(0)
}
async function tab(kind) {
	await page.locator(`[data-tab=${kind}]`).click()
}
async function add(title) {
	await page.locator('[data-connection-add]').click()
	await field('name').fill(title)
}
async function submit(action, status = 200) {
	const pendingSave = observe('POST')
	await action()
	const response = await pendingSave
	assert.equal(response.status(), status)
	return response.json()
}
async function park() {
	await keep.click()
	await confirm.click()
	await expect(editor).toHaveCount(0)
}
async function resume(title) {
	await pending(title)
		.getByRole('button', { name: text('继续编辑', 'Resume editing') })
		.click()
	await expect(field('name')).toHaveValue(title)
}
async function discard(title) {
	await pending(title)
		.getByRole('button', { name: text('放弃草稿', 'Discard draft') })
		.click()
	await expect(pending(title)).toHaveCount(0)
}
async function readSettings() {
	const response = observe('GET')
	await page.reload({ waitUntil: 'domcontentloaded' })
	const loaded = await response
	assert.equal(loaded.status(), 200)
	return loaded.json()
}
function assertNames(state, names) {
	assert.deepEqual(state.connections?.map((row) => row.name) ?? [], names)
	assert.equal(JSON.stringify(state).includes(fixtureKey), false)
}

try {
	await page.goto(base + '/user/settings/ai', { waitUntil: 'domcontentloaded' })
	await signIn(owner)
	await expect(assistant).toBeVisible()
	await add(chatTitle)
	await field('endpoint').fill(ordinaryURL)
	await field('model').fill('chat-model')
	await field('api_key').fill(randomUUID())
	const initial = await submit(() => saveButton.click())
	assertNames(initial, [chatTitle])
	const chatId = initial.connections[0].id
	await expect(editor).toHaveCount(0)
	const chatDefault = await submit(() => assistant.selectOption(chatId))
	assert.equal(chatDefault.assistant, chatId)
	await expect(assistant).toHaveValue(chatId)

	await add(parkedTitle)
	await field('endpoint').fill(ordinaryURL)
	await field('api_key').fill(fixtureKey)
	await keep.click()
	await expect(
		editor.getByRole('status').filter({
			hasText: text(/^只在当前设置页保留草稿/, /^Keep this draft on the current settings page/),
		}),
	).toBeVisible()
	await page.keyboard.press('Escape')
	await expect(confirm).toHaveCount(0)
	assert.ok((await field('api_key').inputValue()) === fixtureKey)
	await park()
	await expect(pending(parkedTitle)).toBeVisible()

	await tab('transcription')
	await expect(speech).toBeVisible()
	await expect(drafts).toHaveCount(0)
	await add(voiceTitle)
	await field('endpoint').fill('https://speech.example.invalid/v1')
	await field('model').fill('whisper-model')
	await field('api_key').fill(randomUUID())
	const both = await submit(() => saveButton.click())
	assertNames(both, [chatTitle, voiceTitle])
	const voiceId = both.connections[1].id
	await expect(editor).toHaveCount(0)
	const voiceDefault = await submit(() => speech.selectOption(voiceId))
	assert.equal(voiceDefault.transcription, voiceId)
	await expect(speech).toHaveValue(voiceId)

	await tab('chat')
	await expect(pending(parkedTitle)).toBeVisible()
	await entry(chatId).locator('[data-edit]').click()
	await field('name').fill('Retain after server refusal')
	await field('endpoint').fill('http://provider.example.invalid/v1')
	await field('api_key').fill(randomUUID())
	await submit(() => saveButton.click(), 422)
	await expect(editor.getByRole('alert')).toBeVisible()
	await expect(field('name')).toHaveValue('Retain after server refusal')
	await park()
	await expect(pending(parkedTitle)).toBeVisible()
	await expect(pending('Retain after server refusal')).toBeVisible()
	await entry(chatId).locator('[data-edit]').click()
	await expect(field('name')).toHaveValue('Retain after server refusal')
	await expect(field('api_key')).toBeEmpty()
	await park()

	await entry(chatId).locator('[data-remove]').click()
	const afterRemoval = await submit(() => editor.locator('[data-remove-confirm]').click())
	assertNames(afterRemoval, [voiceTitle])
	assert.equal(afterRemoval.assistant ?? '', '')
	assert.equal(afterRemoval.transcription, voiceId)
	await expect(assistant).toHaveValue('')
	await expect(entry(chatId)).toHaveCount(0)
	await resume('Retain after server refusal')
	await expect(saveButton).toBeDisabled()
	await expect(editor.getByRole('alert')).toContainText(text('已在别处修改或删除', 'changed or was removed'))
	await expect(field('api_key')).toBeEmpty()
	await park()
	await discard('Retain after server refusal')

	await resume(parkedTitle)
	await expect(field('endpoint')).toHaveValue(ordinaryURL)
	await expect(field('model')).toBeEmpty()
	await expect(field('api_key')).toBeEmpty()
	await field('endpoint').fill('https://with-user:with-password@example.invalid/v1?credential=fixture')
	await park()
	await resume(parkedTitle)
	await expect(field('endpoint')).toBeEmpty()
	assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
	await park()
	await page.screenshot({ path: `${output}/language-drafts-${width}.png`, animations: 'disabled' })
	const browserStorage = await page.evaluate(
		(markers) => {
			for (const storage of [localStorage, sessionStorage]) {
				for (let index = 0; index < storage.length; index += 1) {
					const key = storage.key(index)
					if (markers.some((marker) => key?.includes(marker) || storage.getItem(key)?.includes(marker)))
						return true
				}
			}
			return false
		},
		[parkedTitle, fixtureKey],
	)
	assert.equal(browserStorage, false)
	const persisted = await readSettings()
	assertNames(persisted, [voiceTitle])
	assert.equal(persisted.transcription, voiceId)
	await expect(assistant).toBeVisible()
	await expect(drafts).toHaveCount(0)

	await add('Navigation boundary draft')
	await park()
	await page.goto(base + '/about', { waitUntil: 'domcontentloaded' })
	// Wait for the new document to finish restoring the current login before going back.
	await expect(page.locator('.identity')).toBeVisible()
	await page.goBack({ waitUntil: 'domcontentloaded' })
	await expect(assistant).toBeVisible()
	await expect(drafts).toHaveCount(0)

	await add('Account boundary draft')
	await park()
	await page.evaluate(() => (window.modelDraftTestDocument = true))
	await page.locator('.identity').click()
	await page
		.getByRole('button', { name: text('记住此账号并切换', 'Remember and switch'), exact: true })
		.click()
	await signIn(viewer)
	await page.locator('.identity').click()
	await page.getByRole('button', { name: /^(模型与共享|Models & sharing)$/ }).click()
	assert.ok(await page.evaluate(() => window.modelDraftTestDocument === true))
	await expect(assistant).toBeVisible()
	await expect(drafts).toHaveCount(0)
	await tab('transcription')
	await expect(speech).toHaveValue('')
	await expect(entry(voiceId)).toHaveCount(0)
	assert.deepEqual(errors, [])
	console.log(
		'PASS page-scoped model drafts, server rejection, deletion clears only its default, and account isolation',
		engine,
		width,
	)
} finally {
	await browser.close()
}
