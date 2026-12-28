import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect as baseExpect } from '@playwright/test'
import { api, base, browser, chats, engine, english, evidence, login, sameOrigin, users } from './arona-flow-lab.mjs'

const expect = baseExpect.configure({ timeout: 12_000 })
const mobile = engine === 'webkit'
const width = mobile ? 390 : 1440
const context = await browser.newContext({
	baseURL: base, locale: 'en', viewport: { width, height: 900 },
	isMobile: mobile, hasTouch: mobile, serviceWorkers: 'block',
})
const second = await browser.newContext({ baseURL: base, serviceWorkers: 'block' })
const page = await context.newPage()
const mode = process.env.ARONA_PRIVATE_MODE
const drive = api + '/drive/files'
const name = 'Private collected image.png'
const otherName = 'Second account image.png'
const image = Buffer.from(
	'iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAIAAAD8GO2jAAAAKklEQVR4nGOQqV5GU8QwasGoBaMWjFowasGoBaMWjFowasGoBaMWDBULAOZ69D1JDQfDAAAAAElFTkSuQmCC',
	'base64',
)
const hash = createHash('sha256').update(image).digest('hex')
const button = (label) => page.getByRole('button', { name: label, exact: true })
const username = page.locator('input[autocomplete=username]')
const input = page.locator('.ar-composer textarea')
const card = page.locator('[aria-label="Turn 1"] .ar-file').filter({ hasText: name })
const thumbnail = card.getByRole('button', { name: 'Preview image', exact: true })
const issues = []
const release = Promise.withResolvers()
assert.ok(mode?.endsWith('/peer/mode'))
page.setDefaultTimeout(13_000)
page.on('pageerror', (error) => issues.push(error.name))

async function json(response, code) {
	assert.equal(response.status(), code, new URL(response.url()).pathname)
	return response.json()
}
async function signIn(user) {
	await username.fill(user.username)
	await page.locator('#password').fill(user.password)
	await page.locator('button[type=submit]').click()
	await expect(username).toBeHidden()
}
async function openHistory() {
	if (!(await page.getByRole('complementary', { name: 'Conversations', exact: true }).isVisible()))
		await button('Conversation history').click()
}
async function drivePage() {
	if (mobile) {
		await openHistory()
		await page.getByRole('dialog', { name: 'History', exact: true })
			.getByRole('button', { name: 'Open Astering menu', exact: true }).click()
		await page.getByRole('dialog', { name: 'Navigation', exact: true })
			.getByRole('link', { name: 'Drive', exact: true }).click()
	} else {
		await page.getByRole('link', { name: 'Drive', exact: true }).first().click()
	}
	await expect(page).toHaveURL(base + '/drive')
}
async function signOut() {
	await button('Account and display').click()
	await page.getByRole('dialog', { name: 'Account and display', exact: true })
		.getByRole('button', { name: 'Sign out', exact: true }).click()
	await expect(username).toBeVisible()
}

try {
	await sameOrigin(context, issues)
	await sameOrigin(second, issues)
	await english(page, users[0].uid)
	await english(page, users[1].uid)
	const owner = await login(context, users[0])
	const reader = await login(second, users[1])
	const create = (client, headers, title) => client.request.post(chats, { headers, data: { title } }).then((res) => json(res, 201))
	const ownerChat = await create(context, owner, 'A saved private image')
	const otherChat = await create(second, reader, 'Independent file chat')
	const ownerDetail = `${chats}/${ownerChat.id}`
	const otherDetail = `${chats}/${otherChat.id}`
	const source = await json(await context.request.post(drive, {
		headers: owner, multipart: { file: { name, mimeType: 'image/png', buffer: image } },
	}), 200)
	const otherSource = await json(await second.request.post(drive, {
		headers: reader, multipart: { file: { name: otherName, mimeType: 'image/png', buffer: image } },
	}), 200)
	assert.notEqual(source.file_id, otherSource.file_id)
	const deniedReference = await second.request.post(otherDetail + '/attachments/from-drive', {
		headers: reader, data: { file_id: source.file_id },
	})
	assert.ok([403, 404].includes(deniedReference.status()))
	assert.equal((await json(await second.request.get(otherDetail, { headers: reader }), 200)).draft_attachments?.length ?? 0, 0)
	const independent = await json(await second.request.post(otherDetail + '/attachments/from-drive', {
		headers: reader, data: { file_id: otherSource.file_id },
	}), 201)
	assert.equal(independent.id, hash)
	assert.equal(independent.drive_file_id, otherSource.file_id)

	const ownerURL = base + '/ai?chat=' + ownerChat.id
	await page.goto(ownerURL, { waitUntil: 'domcontentloaded' })
	await username.or(input).first().waitFor()
	if (await username.isVisible()) await signIn(users[0])
	await button('Attach').focus()
	await page.keyboard.press('Enter')
	await page.keyboard.press('ArrowDown')
	await expect(page.getByRole('menuitem', { name: 'Choose from Drive' })).toBeFocused()
	await page.keyboard.press('Enter')
	const picker = page.getByRole('dialog', { name: 'Choose from Drive', exact: true })
	await picker.getByRole('button', { name, exact: true }).click()
	await picker.getByRole('button', { name: 'Use selection', exact: true }).click()
	await expect(picker).toBeHidden()
	const saved = await json(await context.request.get(ownerDetail, { headers: owner }), 200)
	assert.deepEqual(saved.draft_attachments.map((item) => [item.id, item.drive_file_id]), [[hash, source.file_id]])
	await writeFile(mode, JSON.stringify({ images: [hash] }))
	await input.fill('Review the single fixture history image.')
	await button('Send').click()
	await expect(page.getByText('The attached history image was received.', { exact: true })).toBeVisible()
	await expect(thumbnail).toBeVisible()
	const stored = await json(await context.request.get(ownerDetail, { headers: owner }), 200)
	assert.deepEqual(stored.turns[0].attachments.map((item) => [item.id, item.drive_file_id]), [[hash, source.file_id]])
	const file = `${ownerDetail}/attachments/${hash}`
	const ownBytes = await context.request.get(file, { headers: owner })
	assert.equal(ownBytes.status(), 200)
	assert.deepEqual(await ownBytes.body(), image)
	const etag = ownBytes.headers().etag
	assert.ok(etag?.includes(hash))
	assert.equal((await context.request.get(file, { headers: { ...owner, 'If-None-Match': etag } })).status(), 304)
	for (const path of [file, drive + `/${source.file_id}/download`, ownerDetail + '/export?format=zip']) {
		const blocked = await second.request.get(path, { headers: { ...reader, 'If-None-Match': etag } })
		assert.ok([403, 404].includes(blocked.status()), `forwarded URL was not denied: ${blocked.status()}`)
		assert.equal(blocked.headers().etag, undefined)
		assert.notDeepEqual(await blocked.body(), image)
	}
	const ownOtherBytes = await second.request.get(`${otherDetail}/attachments/${hash}`, { headers: reader })
	assert.equal(ownOtherBytes.status(), 200)
	assert.deepEqual(await ownOtherBytes.body(), image)

	let downloads = 0
	page.on('download', () => downloads++)
	await page.route(base + file, (route) => route.fulfill({ status: 503, json: { message: 'Temporary fixture error' } }), { times: 1 })
	await page.reload({ waitUntil: 'domcontentloaded' })
	await expect(card.getByRole('alert')).toHaveText('Could not load attachment')
	const retry = card.getByRole('button', { name: 'Retry attachment', exact: true })
	await retry.focus()
	await page.keyboard.press('Enter')
	await expect(thumbnail).toBeFocused()
	await expect(thumbnail.locator('img')).toBeVisible()
	await page.keyboard.press('Enter')
	const preview = page.getByRole('dialog', { name, exact: true })
	await expect(preview.getByRole('img')).toBeVisible()
	await page.keyboard.press('Escape')
	await expect(preview).toBeHidden()
	await expect(thumbnail).toBeFocused()
	assert.equal(downloads, 0)
	await page.screenshot({ path: join(evidence, 'history-image-recovered.png') })

	// Detach the application view, then catch a genuine authorized response to
	// the next history preview. The response has already passed authentication.
	await page.evaluate(() => { window.fixtureSameDocument = true })
	await drivePage()
	let lateStatus
	let forwarded = false
	await page.route(base + file, async (route) => {
		const response = await route.fetch().catch(() => undefined)
		lateStatus = response?.status() ?? 0
		if (!response) return
		await release.promise
		await route.fulfill({ response }).catch(() => {})
		forwarded = true
	}, { times: 1 })
	await page.goBack()
	await expect(page).toHaveURL(ownerURL)
	await expect.poll(() => lateStatus).toBe(200)
	await expect(thumbnail).toHaveCount(0)
	await drivePage()
	await signOut()
	await signIn(users[1])
	release.resolve()
	await expect.poll(() => forwarded).toBe(true)
	const refused = page.waitForResponse((response) => response.url() === base + ownerDetail
		&& response.request().method() === 'GET')
	await page.goBack()
	await expect(page).toHaveURL(ownerURL)
	assert.ok([403, 404].includes((await refused).status()))
	await expect(page.getByText('Record not found.', { exact: true })
		.or(page.getByText('This account does not have access.', { exact: true }))).toBeVisible()
	assert.equal(await page.evaluate(() => window.fixtureSameDocument), true)
	await expect(page.getByText('The attached history image was received.', { exact: true })).toHaveCount(0)
	await expect(page.getByAltText(name, { exact: true })).toHaveCount(0)
	await expect(page.getByRole('dialog', { name })).toHaveCount(0)
	await page.screenshot({ path: join(evidence, 'history-image-other-account.png') })
	assert.deepEqual(issues, [])
	console.log('PASS historic image retry and focus, forwarded file denied under matching bytes and ETag, same-document login switch hides late image', engine, width)
} catch (error) {
	await page.screenshot({ path: join(evidence, 'history-image-failure.png') }).catch(() => {})
	throw error
} finally {
	release.resolve()
	await second.close()
	await browser.close()
}
