import assert from 'node:assert/strict'
import { join } from 'node:path'
import { expect as baseExpect } from '@playwright/test'
import { api, base, browser, chats, engine, english, evidence, login, sameOrigin, users } from './arona-flow-lab.mjs'

const expect = baseExpect.configure({ timeout: 10000 })
const width = engine === 'webkit' ? 390 : 320
const context = await browser.newContext({
	baseURL: base, locale: 'en', viewport: { width, height: 844 },
	isMobile: true, hasTouch: true, serviceWorkers: 'block',
})
const page = await context.newPage()
page.setDefaultTimeout(10000)
const issues = []
const stages = []
let inboxReads = 0
page.on('pageerror', (error) => issues.push(error.name))
page.on('response', (response) => {
	if (new URL(response.url()).pathname === api + '/notifications' && response.status() === 200) inboxReads++
})
await sameOrigin(context, issues)
await english(page, users[0].uid)
await page.addInitScript(() => {
	window.fixtureMicRequests = 0
	Object.defineProperty(navigator.mediaDevices, 'getUserMedia', {
		value: async () => {
			window.fixtureMicRequests++
			throw new DOMException('The browser fixture cannot access a microphone.', 'NotAllowedError')
		},
	})
})

try {
	const headers = await login(context, users[0])
	const made = await context.request.post(chats, { headers, data: { title: 'Mobile site menu fixture' } })
	assert.equal(made.status(), 201)
	const chat = await made.json()
	const url = base + '/ai?chat=' + chat.id
	const input = page.locator('.ar-composer textarea')
	const historyOpen = page.getByRole('button', { name: 'Conversation history', exact: true })
	const history = page.getByRole('dialog', { name: 'History', exact: true })
	const navigation = page.getByRole('dialog', { name: 'Navigation', exact: true })
	const tray = page.getByRole('dialog', { name: 'Notifications', exact: true })
	const search = page.getByRole('dialog', { name: 'Search and actions', exact: true })
	const account = page.getByRole('dialog', { name: 'Account and display', exact: true })
	const voice = page.locator('dialog.voice-unit[open]')
	const draft = 'Keep the same unsent draft through the site menus.'
	await page.goto(url)
	const loginForm = page.locator('input[autocomplete=username]')
	await loginForm.or(input).first().waitFor()
	if (await loginForm.isVisible()) {
		await loginForm.fill(users[0].username)
		await page.locator('#password').fill(users[0].password)
		await page.locator('button[type=submit]').click()
	}
	await input.fill(draft)
	const editor = await input.elementHandle()
	await expect(page.locator('.mast.conversation')).toBeHidden()

	stages.push('open mobile site controls from history while dictation options are open')
	await page.getByRole('button', { name: 'Dictate', exact: true }).tap()
	await expect(voice).toBeVisible()
	await historyOpen.tap()
	await history.getByRole('button', { name: 'Open Astering menu', exact: true }).tap()
	await expect(navigation).toBeVisible()
	await expect(history).toBeHidden()
	const bell = navigation.getByRole('button', { name: /^Notifications/ })
	await expect(bell).toBeVisible()
	await bell.tap()
	await expect(tray.getByText('No notifications yet', { exact: true })).toBeVisible()
	assert.ok(inboxReads > 0)
	await expect(voice).toHaveCount(1)
	await page.screenshot({ path: join(evidence, 'site-menu-notifications.png') })
	await page.keyboard.press('Escape')
	await expect(tray).toBeHidden()
	await expect(navigation).toBeVisible()
	await expect(bell).toBeFocused()
	await expect(voice).toHaveCount(1)

	stages.push('leave search and account without closing the navigation below')
	const searchOpen = navigation.getByRole('button', { name: 'Search and actions', exact: true })
	await searchOpen.tap()
	const searchInput = search.getByRole('combobox', { name: 'Search and actions', exact: true })
	await searchInput.fill('synthetic search')
	await searchInput.evaluate((input) => {
		input.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }))
		input.dispatchEvent(new KeyboardEvent('keydown', {
			key: 'Escape', bubbles: true, cancelable: true, isComposing: true,
		}))
		input.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }))
	})
	await expect(searchInput).toHaveValue('synthetic search')
	await page.keyboard.press('Escape')
	await expect(search).toBeHidden()
	await expect(navigation).toBeVisible()
	await expect(searchOpen).toBeFocused()

	stages.push('keep search task drafts until the user confirms dismissal')
	await searchOpen.tap()
	await search.getByRole('button', { name: 'New task', exact: true }).tap()
	const newTask = page.getByRole('dialog', { name: 'New task', exact: true })
	const taskDraft = newTask.getByRole('textbox', { name: 'Task titles, one per line' })
	await taskDraft.fill('Keep this separate task draft until confirmed.')
	const confirmations = []
	page.once('dialog', async (dialog) => {
		confirmations.push(dialog.message())
		await dialog.dismiss()
	})
	await page.keyboard.press('Escape')
	await expect.poll(() => confirmations).toEqual(['Discard this task draft?'])
	await expect(taskDraft).toHaveValue('Keep this separate task draft until confirmed.')
	await expect(navigation).toBeVisible()
	await expect(voice).toHaveCount(1)
	page.once('dialog', async (dialog) => {
		confirmations.push(dialog.message())
		await dialog.accept()
	})
	await page.keyboard.press('Escape')
	await expect(newTask).toBeHidden()
	await expect(searchOpen).toBeFocused()
	assert.deepEqual(confirmations, ['Discard this task draft?', 'Discard this task draft?'])

	const accountOpen = navigation.getByRole('button', { name: 'Account and display', exact: true })
	await accountOpen.tap()
	await expect(account.getByRole('button', { name: 'Sign out', exact: true })).toBeVisible()
	await page.keyboard.press('Escape')
	await expect(account).toBeHidden()
	await expect(navigation).toBeVisible()
	await expect(accountOpen).toBeFocused()
	await expect(voice).toHaveCount(1)
	await page.keyboard.press('Escape')
	await expect(navigation).toBeHidden()
	await expect(historyOpen).toBeFocused()
	await expect(voice).toHaveCount(1)
	await page.keyboard.press('Escape')
	await expect(voice).toHaveCount(0)
	await expect(input).toHaveValue(draft)
	assert.ok(await input.evaluate((node, previous) => node === previous, editor))
	await editor.dispose()
	await expect(page).toHaveURL(url)
	stages.push('close the layer stack on actual navigation and restore the draft on Back')
	await historyOpen.tap()
	await history.getByRole('button', { name: 'Open Astering menu', exact: true }).tap()
	await accountOpen.tap()
	await account.getByRole('button', { name: 'Account settings', exact: true }).tap()
	await expect(page).toHaveURL(base + '/user/settings/general')
	await expect(account).toBeHidden()
	await expect(navigation).toBeHidden()
	await page.goBack()
	await expect(page).toHaveURL(url)
	await expect(input).toHaveValue(draft)
	assert.equal(await page.evaluate(() => window.fixtureMicRequests), 0)
	assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
	assert.deepEqual(issues, [])
	console.log('PASS mobile Arona navigation layers preserve dictation, focus, real notifications, and the draft', engine, width)
} catch (error) {
	console.log('Site menu stages:', stages)
	await page.screenshot({ path: join(evidence, 'site-menu-failure.png') }).catch(() => {})
	throw error
} finally {
	await context.close()
	await browser.close()
}
