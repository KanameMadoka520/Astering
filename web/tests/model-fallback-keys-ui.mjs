import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { chromium, expect, firefox, webkit } from '@playwright/test'

const {
	base,
	engine = 'chromium',
	width = 320,
	locale = 'en',
	username,
	password,
} = JSON.parse(readFileSync(0, 'utf8'))
assert.match(base, /^http:\/\/127\.0\.0\.1:[0-9]+$/)
assert.ok(username && password)
const zh = locale === 'zh-CN'
const text = (chinese, english) => (zh ? chinese : english)
const title = 'Fallback key fixture ' + randomUUID()
const keys = Array.from({ length: 4 }, () => randomUUID())
const browser = await { chromium, firefox, webkit }[engine].launch({
	executablePath: process.env.BROWSER_PATH,
})
const context = await browser.newContext({
	viewport: { width, height: 900 },
	locale,
	hasTouch: width < 500,
	serviceWorkers: 'block',
})
const external = []
await context.route('**/*', (route) => {
	if (new URL(route.request().url()).origin === base) return route.continue()
	external.push('external request')
	return route.abort()
})
const page = await context.newPage()
const errors = []
page.on('pageerror', (error) => errors.push(error.name))
const editor = page.locator('dialog[open]')
const entry = page.locator('[data-arona-connection]').filter({ hasText: title })
const primary = editor.locator('[name=api_key]')
const backups = editor.locator('input[id^=ar-backup-]')
const add = editor.getByRole('button', { name: text('添加备用密钥', 'Add backup key') })
const open = () => entry.locator('[data-edit]').click()
const settingsResponse = (method) =>
	page.waitForResponse(
		(response) => response.url().endsWith('/api/v2/ai/settings') && response.request().method() === method,
	)
async function submit(locator = editor.locator('[data-connection-save]')) {
	const saved = settingsResponse('POST')
	await locator.click()
	const response = await saved
	assert.equal(response.status(), 200)
	const state = await response.json()
	assert.ok(keys.every((key) => !JSON.stringify(state).includes(key)))
	assert.ok((state.connections ?? []).every((connection) => !('api_key' in connection)))
	return state.connections?.find((connection) => connection.name === title)
}
const ids = (row) => {
	const saved = row.fallback_keys ?? []
	assert.ok(saved.every((key) => Object.keys(key).length === 1 && typeof key.id === 'string'))
	return saved.map((key) => key.id)
}

try {
	await page.goto(base + '/user/settings/ai', { waitUntil: 'domcontentloaded' })
	await page.locator('input[autocomplete=username]').fill(username)
	await page.locator('#password').fill(password)
	await page.locator('button[type=submit]').click()
	await expect(page.locator('input[autocomplete=username]')).toHaveCount(0)

	await page.locator('[data-connection-add]').click()
	await editor.locator('[name=name]').fill(title)
	await editor.locator('[name=endpoint]').fill('https://api.openai.com/v1')
	await editor.locator('[name=model]').fill('synthetic-model')
	await primary.fill(keys[0])
	await add.click()
	await expect(backups.nth(0)).toBeFocused()
	await expect(backups.nth(0)).toHaveAttribute('type', 'password')
	await backups.nth(0).fill(keys[1])
	await add.click()
	await backups.nth(1).fill(keys[2])
	assert.ok(await editor.evaluate((dialog) => dialog.scrollWidth <= dialog.clientWidth + 1))
	const initial = ids(await submit())
	assert.equal(initial.length, 2)
	await expect(
		entry.locator('a[href="https://platform.openai.com/settings/organization/billing/overview"]'),
	).toBeVisible()
	await expect(entry.locator('a[href="https://platform.openai.com/usage"]')).toBeVisible()

	await open()
	await expect(primary).toBeEmpty()
	await expect(backups.nth(0)).toBeEmpty()
	await expect(backups.nth(1)).toBeEmpty()
	await editor.getByRole('button', { name: text('上移备用密钥 2', 'Move backup key 2 up') }).click()
	await backups.nth(0).fill(keys[3])
	await editor.locator('[data-keep-connection]').click()
	await editor.locator('[data-confirm-keep]').click()
	await page
		.locator('[data-connection-drafts]')
		.getByRole('button', { name: text('继续编辑', 'Resume editing') })
		.click()
	await expect(backups.nth(0)).toBeEmpty()
	await expect(backups.nth(1)).toBeEmpty()
	assert.equal(
		await page.evaluate(
			(markers) =>
				[localStorage, sessionStorage].some((storage) =>
					Object.entries(storage).some((entry) => markers.some((marker) => entry.join().includes(marker))),
				),
			keys,
		),
		false,
	)
	await backups.nth(0).fill(keys[3])
	assert.deepEqual(ids(await submit()), initial.toReversed())

	await page.reload({ waitUntil: 'domcontentloaded' })
	await open()
	await expect(backups).toHaveCount(2)
	assert.deepEqual(await backups.evaluateAll((inputs) => inputs.map((input) => input.id)), [
		'ar-backup-' + initial[1],
		'ar-backup-' + initial[0],
	])
	await expect(backups.nth(0)).toBeEmpty()
	await editor.getByRole('button', { name: text('移除备用密钥 1', 'Remove backup key 1') }).click()
	page.once('dialog', (confirmation) => confirmation.accept())
	await editor.getByRole('button', { name: text('取消', 'Cancel'), exact: true }).click()
	await open()
	await expect(backups).toHaveCount(2)
	await editor.getByRole('button', { name: text('移除备用密钥 1', 'Remove backup key 1') }).click()
	assert.deepEqual(ids(await submit()), [initial[0]])

	await open()
	await editor.locator('[name=endpoint]').fill('https://api.openai.com.example.invalid/v1')
	await expect(backups).toHaveCount(0)
	await primary.fill(keys[0])
	assert.deepEqual(ids(await submit()), [])
	await expect(entry.locator('a[href^="https://platform.openai.com/"]')).toHaveCount(0)

	await entry.locator('[data-remove]').click()
	assert.equal(await submit(editor.locator('[data-remove-confirm]')), undefined)
	assert.deepEqual(errors, [])
	assert.deepEqual(external, [])
	console.log(`Backup key settings passed at ${width}px (${locale})`)
} finally {
	await browser.close()
}
