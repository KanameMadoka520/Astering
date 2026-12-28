import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { chromium, webkit, firefox, expect } from '@playwright/test'

const { base, password, output, restricted, engine, width } = JSON.parse(readFileSync(0, 'utf-8'))
assert.match(base, /^http:\/\/127\.0\.0\.1:[0-9]+$/)
const failures = []
const browser = await { chromium, webkit, firefox }[engine].launch({
	executablePath: process.env.BROWSER_PATH,
})
const id = restricted ? 'withdraw' : 'allow'
const locale = width === 1366 || engine === 'firefox' ? 'en' : 'zh-CN'
async function login(username) {
	const context = await browser.newContext({
		viewport: { width, height: width === 320 ? 690 : 860 },
		locale,
		serviceWorkers: 'block',
	})
	const page = await context.newPage()
	page.setDefaultTimeout(14500)
	page.on('pageerror', (e) => failures.push(e.name))
	await context.route('**/*', (route) => {
		if (new URL(route.request().url()).origin === base) return route.continue()
		failures.push('external')
		return route.abort()
	})
	await page.goto(base + '/user/settings/ai', { waitUntil: 'domcontentloaded' })
	await page.locator('input[autocomplete=username]').fill(username)
	await page.locator('#password').fill(password)
	await page.locator('button[type=submit]').click()
	const panel = page.locator('.ar-settings')
	await panel.locator('[data-connection-add]').waitFor()
	await expect(panel.locator('[data-tab=transcription]')).toHaveText(locale === 'en' ? 'Speech' : '语音识别')
	return { page, panel }
}

async function guard(page, panel, mcp) {
	const kind = mcp ? 'mcp' : 'transcription'
	const box = panel.locator('dialog[open]')
	await panel.locator(mcp ? '[data-mcp-add]' : '[data-connection-add]').click()
	const input = box.locator(mcp ? '[data-mcp-name]' : 'input[name=name]')
	await input.fill('My unsaved draft')
	const prompts = []
	async function decision(dialog) {
		prompts.push(dialog.type())
		if (prompts.length === 1) await dialog.dismiss()
		else await dialog.accept()
	}
	page.on('dialog', decision)
	try {
		await page.evaluate(() => history.back())
		await expect.poll(() => prompts.length).toBe(1)
		await expect.poll(() => new URL(page.url()).searchParams.get('tab')).toBe(kind)
		await expect(input).toHaveValue('My unsaved draft')
		await page.keyboard.press('Escape')
		await expect(box).toHaveCount(0)
		assert.deepEqual(prompts, ['confirm', 'confirm'])
	} finally {
		page.off('dialog', decision)
	}
}

async function photo(page, file) {
	const metrics = await page.evaluate(() => {
		const dialog = document.querySelector('dialog[open]')
		const visible = (el) => el.scrollWidth - el.clientWidth
		return [visible(document.documentElement), dialog ? visible(dialog) : 0]
	})
	assert(
		metrics.every((n) => n < 3),
		{ metrics, width },
	)
	await page.screenshot({ path: output + '/' + id + '-' + file + '.png', animations: 'disabled' })
}

async function selectVoice(panel) {
	await expect(panel.locator('[data-default-role]')).toHaveCount(2)
	await panel.locator('[data-tab=transcription]').click()
	await expect(panel.locator('[data-default-role]')).toHaveCount(1)
	await expect(panel.locator('[data-default-role=transcription]')).toBeVisible()
}

async function recipient() {
	const { page, panel } = await login('reader')
	const documentEpoch = await page.evaluate(() => performance.timeOrigin)
	await selectVoice(panel)
	await page.goBack()
	await expect(panel.locator('[data-tab=chat]')).toHaveAttribute('aria-pressed', 'true')
	await selectVoice(panel)
	assert.equal(await page.evaluate(() => performance.timeOrigin), documentEpoch)
	const shared = panel.locator('.ar-shared')
	const settings = await panel.innerText()
	assert(
		!settings.includes('models.example.invalid') &&
			!settings.includes('Spectrum') &&
			!settings.includes('Field mic'),
	)
	if (restricted) {
		await expect(shared).toHaveCount(0)
		await expect(panel).not.toContainText('lab-file')
	} else {
		await expect(shared).toHaveCount(1)
		await expect(shared).toContainText('lab-file')
		await expect(shared.locator('[data-dictation=unavailable]')).toBeVisible()
		assert(!(await panel.innerText()).includes('models.example.invalid'))
		const choose = shared.getByRole('button')
		await photo(page, 'offer')
		await expect(choose).toBeInViewport({ ratio: 1 })
		await choose.click()
		await expect(choose).toHaveAttribute('aria-pressed', 'true')
		await page.reload({ waitUntil: 'domcontentloaded' })
		await panel.locator('[data-connection-add]').waitFor()
		assert.equal(new URL(page.url()).searchParams.get('tab'), 'transcription')
		await expect(panel.locator('[data-tab=transcription]')).toHaveAttribute('aria-pressed', 'true')
		await expect(choose).toHaveAttribute('aria-pressed', 'true')
		await expect(choose).toBeInViewport({ ratio: 1 })
	}
	await photo(page, 'reader')
	await page.context().close()
}

async function owner() {
	const { page, panel } = await login('mapper')
	const privateText = panel.locator('[data-arona-connection=text]')
	await expect(privateText.locator('[data-share]')).toBeDisabled()
	await selectVoice(panel)
	const entry = panel.locator('[data-arona-connection=file]')
	await expect(entry.locator('[data-dictation=unavailable]')).toBeVisible()
	await expect(panel.locator('[data-arona-connection=live] [data-dictation=live]')).toBeVisible()
	await photo(page, 'provider')
	if (!restricted) {
		await guard(page, panel, false)
		await panel.locator('[data-mcp-tab]').click()
		await guard(page, panel, true)
		await page.goBack()
		await expect(entry.locator('[data-dictation=unavailable]')).toBeVisible()
	}
	const sharing = entry.locator('[data-share]')
	await expect(sharing).toBeEnabled()
	await sharing.click()
	const box = panel.locator('dialog[open]')
	const selected = box.locator('.ar-recipient').filter({ hasText: '@reader' })
	if (!restricted) {
		await box.locator('input[type=search]').fill('reader')
		await selected.locator('input').check()
		await box.locator('select').selectOption({ index: 4 })
		await photo(page, 'choose')
		await box.locator('[data-review-share]').click()
		await expect(box).toContainText('@reader')
		await photo(page, 'confirm')
		await box.locator('[data-confirm-share]').click()
		await expect(box.locator('[data-revoke]')).toBeVisible()
		await photo(page, 'done')
	} else {
		await expect(selected.locator('[data-revoke]')).toBeVisible()
		await expect(box.locator('input[type=checkbox],select,[data-review-share]')).toHaveCount(0)
		await photo(page, 'prior')
		await selected.locator('[data-revoke]').click()
		await box.locator('[data-confirm-share]').click()
		await expect(box.locator('[data-revoke]')).toHaveCount(0)
		await expect(box.locator('.ar-saved')).toHaveCount(1)
		await photo(page, 'done')
	}
	await page.keyboard.press('Escape')
	await expect(box).toHaveCount(0)
	if (restricted) await expect(sharing).toBeDisabled()
	await page.context().close()
}
try {
	if (restricted) await recipient()
	await owner()
	if (!restricted) await recipient()
	assert.deepEqual(failures, [])
	console.log(
		'PASS',
		id,
		engine,
		width,
		'personal text only, shared speech defaults, restricted grant UI and layout',
	)
} finally {
	await browser.close()
}
