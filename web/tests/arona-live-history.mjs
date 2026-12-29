import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect } from '@playwright/test'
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

const context = await browser.newContext({
	baseURL: base,
	viewport: { width: 320, height: 640 },
	hasTouch: true,
	isMobile: engine !== 'firefox',
	serviceWorkers: 'block',
})
const outsider = await browser.newContext({ baseURL: base })
const page = await context.newPage()
page.setDefaultTimeout(11000)
const issues = []
const composer = page.locator('.ar-composer textarea')
const drawer = page.getByRole('dialog', { name: 'History', exact: true })
const toolbar = page.getByRole('button', { name: 'Conversation history', exact: true })
const newChat = page.locator('.ar-bar').getByRole('button', { name: 'New conversation', exact: true })
const manage = page.locator('.ar-modal[open]').filter({ has: page.locator('#ar-modal-title') })
const mode = process.env.ARONA_PRIVATE_MODE
const currentTitle = 'Keep this planning conversation'
const otherTitle = 'An independent second chat'
const renamed = 'Renamed second chat'
const draft = 'Keep this unsent draft while editing the other chat.'

try {
	await english(page, users[0].uid)
	await sameOrigin(context, issues)
	await sameOrigin(outsider, issues)
	page.on('pageerror', (error) => issues.push(error.name))
	const headers = await login(context, users[0])
	const others = await login(outsider, users[1])
	const create = async (title) => {
		const response = await context.request.post(chats, { headers, data: { title } })
		assert.equal(response.status(), 201)
		return (await response.json()).id
	}
	const [main, second] = [await create(currentTitle), await create(otherTitle)]
	const read = (id) => context.request.get(`${chats}/${id}`, { headers })
	const saved = async (id) => {
		const response = await read(id)
		assert.equal(response.status(), 200)
		return response.json()
	}
	const normal = `${base}/ai?chat=${main}`
	await page.goto(normal)
	const form = page.locator('input[autocomplete=username]')
	await form.or(composer).first().waitFor()
	if (await form.isVisible()) {
		await form.fill(users[0].username)
		await page.locator('#password').fill(users[0].password)
		await page.locator('button[type=submit]').click()
	}
	async function send(text) {
		await composer.fill(text)
		await page.getByRole('button', { name: 'Send', exact: true }).click()
	}
	await send('Record the first checkpoint marker.')
	await expect(page.getByText('Checkpoint one records the amber trail.', { exact: true })).toBeVisible()
	await expect.poll(async () => (await saved(main)).turns.at(-1)?.status).toBe('completed')
	await composer.fill(draft)
	await toolbar.focus()
	await page.keyboard.press('Enter')
	await expect(drawer).toBeVisible()
	await expect(drawer.locator('a[aria-current=page]')).toHaveAttribute('title', currentTitle)
	await page.keyboard.press('Tab')
	assert.ok(await drawer.evaluate((node) => node.contains(document.activeElement)))
	await page.keyboard.press('Escape')
	await expect(drawer).toBeHidden()
	await expect(toolbar).toBeFocused()
	const remoteTitle = 'Added from another session while history was closed'
	const remote = await outsider.request.post(chats, { headers, data: { title: remoteTitle } })
	assert.equal(remote.status(), 201)
	const elsewhere = (await remote.json()).id
	await toolbar.press('Enter')
	await expect(drawer.locator(`a[href*="chat=${elsewhere}"]`)).toHaveAttribute('title', remoteTitle)
	await expect(drawer.locator('a[aria-current=page]')).toHaveAttribute('title', currentTitle)
	await page.keyboard.press('Escape')
	await expect(composer).toHaveValue(draft)
	const history = async () => {
		if (!(await drawer.isVisible())) await toolbar.click()
	}
	const row = (title) => drawer.getByRole('button', { name: `Manage ${title}`, exact: true })
	const opts = async (title) => {
		await history()
		await row(title).press('Enter')
		await expect(manage).toBeVisible()
	}
	const action = (name) => manage.getByRole('button', { name, exact: true })
	await opts(otherTitle)
	await action('Pin').click()
	await expect.poll(async () => (await saved(second)).pinned).toBe(true)
	await opts(otherTitle)
	await expect(action('Unpin')).toBeVisible()
	await action('Rename').click()
	await manage.getByRole('textbox', { name: 'Title' }).fill(renamed)
	await action('Save').click()
	await expect.poll(async () => (await saved(second)).title).toBe(renamed)
	await opts(renamed)
	await action('Archive').click()
	await expect.poll(async () => (await saved(second)).archived).toBe(true)
	await history()
	await expect(row(renamed)).toHaveCount(0)
	await drawer.getByRole('button', { name: 'Archived', exact: true }).click()
	await opts(renamed)
	await action('Restore').click()
	await expect.poll(async () => (await saved(second)).archived ?? false).toBe(false)
	await history()
	await expect(row(renamed)).toHaveCount(0)
	await drawer.getByRole('button', { name: 'All', exact: true }).click()
	const search = drawer.getByRole('textbox', { name: 'Search conversations', exact: true })
	const searched = page.waitForResponse((response) => {
		const url = new URL(response.url())
		return (
			url.pathname === chats &&
			url.searchParams.get('q') === 'checkpoint' &&
			url.searchParams.get('scope') === 'all'
		)
	})
	await search.fill('checkpoint')
	assert.equal((await searched).status(), 200)
	await expect(drawer.locator('.ar-entry a')).toHaveCount(1)
	await expect(drawer.locator('.ar-entry a')).toHaveAttribute('title', currentTitle)
	await search.fill('')
	await opts(renamed)
	await action('Delete').press('Enter')
	await action('Cancel').press('Enter')
	assert.equal((await read(second)).status(), 200)
	await opts(renamed)
	await action('Delete').click()
	await action('Delete permanently').click()
	await expect.poll(async () => (await read(second)).status()).toBe(404)
	await expect(composer).toHaveValue(draft)
	await expect(page).toHaveURL(normal)
	assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
	assert.equal((await saved(main)).turns.length, 1)
	const nearbyTitle = 'Nearby blank chat'
	const nearby = await create(nearbyTitle)
	console.log(
		'PASS actual pin, rename, scoped transcript search, archive and restore, cancel/delete, and cross-chat draft retention',
	)
	const list = async () => {
		const response = await context.request.get(chats, { headers })
		assert.equal(response.status(), 200)
		return (await response.json()).items.map(({ id }) => id).sort()
	}
	const beforeNew = await list()
	const configure = page.getByRole('button', { name: 'Choose profile and model', exact: true })
	const options = page.getByRole('dialog', { name: 'Profile and model', exact: true })
	const profile = options.getByRole('combobox', { name: 'Profile', exact: true })
	await configure.click()
	await expect(profile).not.toHaveValue('plan')
	await page.keyboard.press('Escape')
	await history()
	await drawer.getByRole('button', { name: 'New conversation', exact: true }).press('Enter')
	await expect(page).toHaveURL(base + '/ai')
	await expect(drawer).toBeHidden()
	await expect(composer).toBeFocused()
	await expect(composer).toHaveValue('')
	const blankDraft = 'Keep this text waiting in the new conversation.'
	await composer.fill(blankDraft)
	await configure.click()
	await profile.selectOption('plan')
	await expect(profile).toHaveValue('plan')
	await page.keyboard.press('Escape')
	await history()
	await drawer.locator(`.ar-entry a[href*="${main}"]`).click()
	await expect(composer).toHaveValue(draft)
	await configure.click()
	await expect(profile).not.toHaveValue('plan')
	await page.keyboard.press('Escape')
	await newChat.click()
	await expect(page).toHaveURL(base + '/ai')
	await expect(composer).toBeFocused()
	await expect(composer).toHaveValue(blankDraft)
	await configure.click()
	await expect(profile).toHaveValue('plan')
	await page.keyboard.press('Escape')
	await composer.fill('')
	await page.goBack()
	await expect(page).toHaveURL(normal)
	await expect(composer).toHaveValue(draft)
	assert.deepEqual(await list(), beforeNew)
	console.log('PASS New from history or the toolbar focuses its own unsent draft and keeps the existing one')

	await writeFile(mode, 'hold-steer')
	await send('Start the steerable survey briefing.')
	await expect(page.getByText('Preparing the original survey scope.', { exact: true })).toBeVisible()
	const run = (await saved(main)).turns.at(-1)
	assert.equal(run.status, 'running')
	assert.ok(
		[403, 404].includes((await outsider.request.delete(`${chats}/${main}`, { headers: others })).status()),
	)
	assert.equal((await context.request.delete(`${chats}/${main}`, { headers })).status(), 409)
	const headerMenu = page.getByRole('button', { name: 'Manage conversation', exact: true })
	await headerMenu.focus()
	await page.keyboard.press('Enter')
	await expect(manage).toBeVisible()
	await expect(action('Delete')).toBeDisabled()
	await expect(
		manage.getByText('Wait for the current operation to finish before deleting this conversation.'),
	).toBeVisible()
	await page.keyboard.press('Escape')
	await expect(headerMenu).toBeFocused()
	await history()
	await drawer.locator(`.ar-entry a[href*="${nearby}"]`).click()
	await expect(page).toHaveURL(base + '/ai?chat=' + nearby)
	await opts(currentTitle)
	await expect(action('Delete')).toBeDisabled()
	await action('Archive').click()
	await expect.poll(async () => (await saved(main)).archived).toBe(true)
	assert.equal((await saved(main)).turns.at(-1).id, run.id)
	assert.equal((await saved(main)).turns.at(-1).status, 'running')
	await opts(currentTitle)
	await action('Restore').click()
	await history()
	await drawer.locator(`.ar-entry a[href*="${main}"]`).click()
	await expect(page).toHaveURL(normal)
	await writeFile(mode, 'release-steer')
	await expect.poll(async () => (await saved(main)).turns.at(-1).status).toBe('completed')
	await headerMenu.click()
	await expect(action('Delete')).toBeEnabled()
	await action('Delete').click()
	await action('Delete permanently').click()
	await expect(page).toHaveURL(base + '/ai')
	await expect(composer).toHaveValue('')
	assert.equal((await read(main)).status(), 404)
	const remaining = await list()
	const before = await saved(nearby)
	await newChat.click()
	await expect(composer).toBeFocused()
	await newChat.click()
	await expect(composer).toBeFocused()
	await expect(composer).toHaveValue('')
	assert.deepEqual(await list(), remaining)
	assert.deepEqual((await saved(nearby)).turns, before.turns)
	assert.deepEqual(issues, [])
	await page.screenshot({ path: join(evidence, 'history-clean-composer.png') })
	console.log(
		'PASS keyboard management protects the active run; deletion and repeated New focus an empty unsent composer',
	)
	const afterReload = 'Keep only the plain draft after reloading the current page.'
	await composer.fill(afterReload)
	await expect(composer).toHaveAttribute('data-text-recovery', 'true')
	page.once('dialog', (dialog) => {
		assert.equal(dialog.type(), 'beforeunload')
		return dialog.accept()
	})
	await page.reload()
	await expect(composer).toHaveValue(afterReload)
	await expect(page.locator('[data-restored-text]')).toBeVisible()
	assert.deepEqual(await list(), remaining)
	assert.equal(
		await page.evaluate((text) => [localStorage, sessionStorage].some((store) =>
			Object.values(store).some((value) => String(value).includes(text)),
		), afterReload),
		false,
	)
	await composer.fill('')
	console.log('PASS the newly focused composer uses the existing protected text-only reload recovery')
} catch (error) {
	await page.screenshot({ path: join(evidence, 'history-failure.png') }).catch(() => {})
	throw error
} finally {
	await writeFile(mode, 'release-steer')
	await context.close()
	await outsider.close()
	await browser.close()
}
