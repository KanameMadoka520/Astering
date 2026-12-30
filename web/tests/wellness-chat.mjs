// Run through tools/rewrite/wellness_chat_browser.py in the isolated lab.
// Stdout is reserved for its checkpoints. Keep credentials and payloads out of logs.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { chromium, expect as baseExpect } from '@playwright/test'

const input = createInterface({ input: process.stdin, terminal: false })
const lines = input[Symbol.asyncIterator]()
async function next() {
	const line = await lines.next()
	assert.ok(!line.done)
	return JSON.parse(line.value)
}
const { site, password, day, width, evidence, photo, prompt, reply, description, connection, model } =
	await next()
assert.match(site, /^http:\/\/127\.0\.0\.1:[1-9]\d+$/)
assert.equal(process.env.DATABASE_URL, undefined)
assert.ok(password && Number.isInteger(width) && width >= 320)
assert.match(day, /^\d{4}-\d{2}-\d{2}$/)
const expect = baseExpect.configure({ timeout: 15000 })
const button = (root, name) => root.getByRole('button', { name, exact: true })
const mobile = width < 600
const browser = await chromium.launch({
	args: ['--disable-background-networking', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'],
})
const context = await browser.newContext({
	baseURL: site,
	viewport: { width, height: mobile ? 820 : 980 },
	isMobile: mobile,
	hasTouch: mobile,
	locale: 'zh-CN',
	timezoneId: 'Asia/Shanghai',
	serviceWorkers: 'block',
})
const chats = '/api/v2/ai/conversations'
const errors = [],
	writes = []
let stage = 'login',
	chat
await context.route('**/*', (route) => {
	const request = route.request()
	const url = new URL(request.url())
	if (url.protocol.startsWith('http') && url.origin !== site) {
		errors.push('external request')
		return route.abort()
	}
	if (!['GET', 'HEAD', 'OPTIONS'].includes(request.method())) {
		const path = url.pathname
		if (path.startsWith('/api/v2/wellness/') || path === '/api/v2/media/convert-photo') {
			errors.push('unexpected direct wellness write or image conversion')
			return route.abort()
		}
		if (path.startsWith('/api/v2/ai/') && !path.endsWith('/read')) {
			const allowed = [chats, chat + '/attachments', chat + '/messages', chat + '/review']
			if (request.method() !== 'POST' || path !== allowed[writes.length]) {
				errors.push('unexpected AI write ' + path)
				return route.abort()
			}
			writes.push(path.slice(path.lastIndexOf('/') + 1))
		}
	}
	return route.continue()
})
const page = await context.newPage()
page.setDefaultTimeout(15000)
page.on('pageerror', (error) => errors.push(error.name))
async function shot(name) {
	await page.evaluate(() => document.fonts.ready)
	await page.screenshot({
		path: join(evidence, 'wellness-chat-' + width + '-' + name + '.png'),
		animations: 'disabled',
	})
}
async function post(path, trigger) {
	const [response] = await Promise.all([
		page.waitForResponse((r) => r.request().method() === 'POST' && new URL(r.url()).pathname === path),
		trigger.click(),
	])
	assert.equal(response.status(), 201, path)
	return response
}
async function image(node) {
	await node.scrollIntoViewIfNeeded()
	await expect(node).toBeVisible()
	await expect(node).toHaveJSProperty('naturalWidth', 96)
	await expect(node).toHaveJSProperty('naturalHeight', 64)
}
try {
	await page.goto('/wellness')
	await page.locator('input[autocomplete=username]').fill('mapper')
	await page.locator('#password').fill(password)
	await page.locator('button[type=submit]').click()
	await expect(page.locator('.wj-meter.water')).toBeVisible()
	await page.locator('.wj-date input').fill(day)
	stage = 'choose vision model'
	await page.locator('[data-log-with-arona]').click()
	const consent = page.getByRole('dialog', { name: '让阿罗娜帮我记' })
	const start = consent.locator('[data-start-wellness-chat]')
	await expect(consent).toContainText(day)
	await expect(consent).toContainText('不改已有模板')
	await expect(start).toBeDisabled()
	const chooser = consent.locator('select')
	await chooser.selectOption(connection)
	await expect(chooser.locator('option:checked')).toContainText(model)
	await expect(chooser.locator('option:checked')).toContainText('图文')
	await expect(start).toBeEnabled()
	await shot('consent')
	const opened = await post(chats, start)
	const { id } = await opened.json()
	assert.match(id, /^[a-f0-9-]{36}$/)
	chat = chats + '/' + id
	const composer = page.locator('.ar-composer[data-voice-chat="' + id + '"]')
	const text = composer.locator('textarea')
	await expect(text).toHaveValue('请帮我记录 ' + day + ' 的打卡，')
	await expect(page.locator('[data-wellness-scope]:visible')).toContainText('读写')
	stage = 'attach Main 10 HEIC'
	const heic = readFileSync(
		new URL('../../server/crates/conversations/tests/fixtures/camera/sample10.heic', import.meta.url),
	)
	await page
		.locator('.ar-draft input[type=file]')
		.setInputFiles({ name: photo + '.HEIC', mimeType: 'image/heic', buffer: heic })
	await expect(page.locator('.ar-queue')).toContainText(photo + '.HEIC')
	const upload = await post(chat + '/attachments', button(page, '上传原件'))
	const attachment = await upload.json()
	assert.equal(attachment.mime, 'image/jpeg')
	assert.equal(attachment.name, photo + '.jpg')
	await expect(page.locator('.ar-draft .ar-file')).toContainText(attachment.name)
	await image(page.locator('.ar-draft .ar-thumbnail img'))
	await text.fill(prompt)
	await shot('draft')
	assert.deepEqual(writes, ['conversations', 'attachments'])
	console.log(JSON.stringify({ stage: 'uploaded', chat: id, attachment: attachment.id }))
	assert.ok((await next()).ok)

	stage = 'send reviewed request'
	const sent = await post(chat + '/messages', button(composer, '发送'))
	const command = sent.request().postDataJSON()
	assert.equal(command.message, prompt)
	assert.equal(command.connection_id, connection)
	assert.deepEqual(command.attachment_ids, [attachment.id])
	assert.equal(command.approval, 'review')
	assert.equal(command.mode, 'write')
	assert.equal(command.tool_modules.wellness, 'write')
	for (const scope of ['project_tasks', 'compass', 'notes']) assert.equal(command.tool_modules[scope], 'off')
	assert.equal(command.search_mode, 'off')
	assert.ok(!command.allow_delete && !command.enable_subagents)
	stage = 'preview before approval'
	await button(page, '查看变更').click()
	const review = page.getByRole('dialog', { name: '审核变更', exact: true })
	const proposal = review.locator('[data-wellness-review]')
	for (const label of [
		'将记录',
		'午餐',
		day + ' 12:04',
		'540 kcal',
		'另记饮水',
		'375 mL',
		'附上对话照片',
		description,
		'分享设置',
	])
		await expect(proposal).toContainText(label)
	await expect(proposal).not.toContainText(attachment.id)
	await image(proposal.locator('.ar-thumbnail img'))
	const receipt = page.locator('[data-receipt=wellness]')
	await expect(receipt).toHaveCount(0)
	await shot('approval')
	console.log(JSON.stringify({ stage: 'review' }))
	const pending = await next()
	stage = 'approve exact pending operation'
	const approval = await post(chat + '/review', button(review, '批准执行'))
	const decision = approval.request().postDataJSON()
	assert.deepEqual(
		[decision.turn_id, decision.operation_id, decision.decision],
		[pending.turn, pending.operation, 'approve'],
	)
	await expect(review).not.toBeVisible()
	await expect(page.getByText(reply, { exact: true })).toBeVisible()
	stage = 'verified meal and water receipt'
	await expect(receipt).toHaveCount(1)
	for (const label of ['打卡已保存', '午餐', description, '540 kcal', '含照片', '饮水', '375 mL'])
		await expect(receipt).toContainText(label)
	await expect(receipt).not.toContainText(attachment.id)
	const link = receipt.getByRole('link', { name: '查看当天记录' })
	await expect(link).toHaveAttribute('href', '/wellness?day=' + day)
	await receipt.scrollIntoViewIfNeeded()
	await shot('receipt')
	stage = 'return to the journal'
	await link.click()
	await expect(page.locator('.wj-date input')).toHaveValue(day)
	await expect(composer).not.toBeVisible()
	const meal = page.locator('.wj-entry[data-kind=lunch]')
	const water = page.locator('.wj-entry[data-kind=water]')
	async function checkEntries() {
		await expect(page.locator('.wj-entry')).toHaveCount(2)
		await expect(meal).toContainText(description)
		await expect(meal).toContainText('540 kcal')
		await expect(water).toContainText('375 mL')
		for (const entry of [meal, water]) await expect(entry.locator('time').first()).toHaveText('12:04')
		await expect(page.locator('.water .wj-reading b')).toHaveText('375')
		await meal.locator('.wj-photo').scrollIntoViewIfNeeded()
		await image(meal.locator('.wj-enlarge.loaded img'))
	}
	await checkEntries()
	await shot('records')
	await page.reload()
	await checkEntries()
	assert.deepEqual(writes, ['conversations', 'attachments', 'messages', 'review'])
	assert.deepEqual(errors, [])
	console.error(
		'PASS',
		width,
		'vision model, HEIC draft, meal and water approval, receipt, journal and reload',
	)
} catch (error) {
	console.error(
		'Wellness chat failed',
		width,
		stage,
		stage === 'login' ? error.name : error.message.slice(0, 1000),
		JSON.stringify({ writes, errors }),
	)
	if (stage !== 'login') await shot('failure').catch(() => {})
	process.exitCode = 1
} finally {
	input.close()
	await browser.close()
}
