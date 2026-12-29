import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { chromium, webkit, expect as baseExpect } from '@playwright/test'

const { LAB_ORIGIN: base, DRIVE_REVIEW_OUTPUT: output, ENGINE: engine } = process.env
assert.match(base, /^http:\/\/127\.0\.0\.1:\d+$/)
assert.ok(output)
const api = base + '/api/v2'
const expect = baseExpect.configure({ timeout: 10_000 })
const button = (root, name) => root.getByRole('button', { name, exact: true })
const file = (name, bytes) => ({ name, buffer: Buffer.alloc(bytes, 105) })
const linked = file('山脊巡检报告·任务已有附件.txt', 99)
const copies = [file('现场记录·可回收甲.txt', 137), file('现场记录·可回收乙.txt', 81)]
const files = [linked, ...copies]
const taskName = '巡检现场复查任务'
const usagePath = '/api/v2/user/storage'
const executePath = '**' + usagePath + '/cleanup/execute'
const inventoryPath = '**' + usagePath + '/files?*'
let token

async function request(path, method = 'GET', body, status = 200) {
	const res = await fetch(api + path, {
		method,
		redirect: 'error',
		headers: {
			'Accept-Language': 'zh-CN',
			...(body && !(body instanceof FormData) ? { 'Content-Type': 'application/json' } : {}),
			...(token ? { Authorization: 'Bearer ' + token } : {}),
		},
		body: body && (body instanceof FormData ? body : JSON.stringify(body)),
	})
	assert.ok([status].flat().includes(res.status), method + ' ' + path + ' → ' + res.status)
	return res
}
const json = async (...args) => (await request(...args)).json()
const usage = () => json('/user/storage')

async function setup() {
	const username = 'drive-review-' + randomUUID().slice(0, 8)
	const password = randomUUID() + randomUUID()
	await request(
		'/register',
		'POST',
		{ username, password, email: username + '@example.test', language: 'zh-CN' },
		201,
	)
	const login = await json('/login', 'POST', { username, password })
	token = login.token
	assert.ok(token)
	const baseline = await usage()
	await Promise.all(
		files.map(async (item) => {
			const data = new FormData()
			data.append('file', new Blob([item.buffer], { type: 'text/plain' }), item.name)
			Object.assign(item, await json('/drive/files', 'POST', data))
		}),
	)
	const project = await json('/projects', 'POST', { title: '山脊巡检记录' }, 201)
	const task = await json('/projects/' + project.id + '/tasks', 'POST', { title: taskName }, 201)
	const attachment = await json(
		`/drive/files/${linked.file_id}/attach`,
		'POST',
		{
			task_id: task.id,
			revision: linked.revision,
		},
		[200, 201],
	)
	assert.equal(attachment.file.id, linked.file_id)
	return { username, password, baseline, attachment: `/tasks/${task.id}/attachments/${attachment.id}` }
}

const browser = await { chromium, webkit }[engine].launch({ executablePath: process.env.BROWSER_PATH })
const context = await browser.newContext({
	locale: 'zh-CN',
	viewport: { width: 320, height: 640 },
	hasTouch: true,
	isMobile: true,
	reducedMotion: 'reduce',
	serviceWorkers: 'block',
})
const page = await context.newPage()
const writes = []
const pageErrors = []
page.on('pageerror', (error) => pageErrors.push(error.name))
const pageDrive = page.getByRole('region', { name: '我的网盘', exact: true })
const pageStorage = page.getByRole('region', { name: '存储空间', exact: true })
const modal = page.getByRole('dialog')
const card = (item) => button(pageDrive, item.name)
const checkbox = (item) => pageStorage.getByRole('checkbox', { name: item.name, exact: true })
const storageRow = (item) => pageStorage.locator(`[data-item="file:${item.file_id}"]`)
const amount = (bytes) => `${bytes} B`

async function shot(name) {
	await page.evaluate(() => document.fonts.ready)
	const overflow = await page.evaluate(() => {
		const surfaces = [
			document.documentElement,
			...document.querySelectorAll(
				'.drive-ui.browser, .storage-ui, dialog[open] .inner, dialog[open] footer',
			),
		]
		return Math.max(...surfaces.map((surface) => surface.scrollWidth - surface.clientWidth))
	})
	assert.ok(overflow <= 1, `${name}: horizontal overflow ${overflow}px`)
	await page.screenshot({ path: join(output, name + '.png'), animations: 'disabled' })
}

async function reviewPurge(names) {
	for (const item of names) await checkbox(item).check()
	await button(pageStorage, '预览清理').tap()
	await expect(modal.getByText(taskName, { exact: false })).toBeVisible()
	const number = names.length - 1
	await button(modal, '继续确认 · ' + number).tap()
	const understands = modal.getByRole('checkbox')
	const proof = modal.getByRole('textbox', { name: '输入 DELETE 确认' })
	const commit = button(modal, '永久删除 · ' + number)
	await expect(commit).toBeDisabled()
	await understands.check()
	await proof.fill('delete')
	await expect(commit).toBeDisabled()
	await proof.fill('DELETE')
	await expect(commit).toBeEnabled()
	return commit
}

async function findInDrive(fontStyle) {
	const search = pageDrive.getByRole('searchbox', { name: '搜索文件名' })
	for (const viewport of [
		{ width: 320, height: 640 },
		{ width: 667, height: 320 },
	]) {
		await page.setViewportSize(viewport)
		await expect(card(linked)).toBeEnabled()
		const field = await search.boundingBox()
		const records = await pageDrive.locator('.results').boundingBox()
		assert.ok(field && records)
		console.log('200% Drive controls', { width: viewport.width, search: field.width, list: records.height })
		if (viewport.height === 320) {
			await pageDrive.evaluate((region) => region.scrollTo({ top: 0, behavior: 'instant' }))
			const first = await card(linked).boundingBox()
			assert.ok(first)
			const visible = Math.max(0, Math.min(viewport.height, first.y + first.height) - Math.max(0, first.y))
			console.log('Short landscape first card visible:', visible)
			assert.ok(visible > 0, 'a real file card begins in the short landscape viewport')
			const rules = pageDrive.locator('details.trash-rules')
			const summary = rules.locator('summary')
			const instruction = rules.getByText('回收站仍占空间。永久删除前须核对引用并输入完整文件名。')
			await expect(instruction).toBeHidden()
			await summary.tap()
			await expect(instruction).toBeVisible()
			await instruction.scrollIntoViewIfNeeded()
			await shot('667-drive-trash-rules')
			await summary.tap()
			await expect(instruction).toBeHidden()
			await pageDrive.evaluate((region) => region.scrollTo({ top: 0, behavior: 'instant' }))
		}
		await shot(`${viewport.width}-drive-search-before-use`)
		assert.ok(field.width >= 190 && field.height >= 44, 'room to read a filename search at 200%')
		assert.ok(records.height >= 128, 'results retain a usable area in a short viewport')
		await search.fill('没有这个文件')
		await expect(pageDrive.getByRole('heading', { name: '没有匹配的文件' })).toBeVisible()
		await search.fill('山脊巡检报告')
		await expect(card(linked)).toBeEnabled()
		await card(linked).tap()
		await expect(modal.getByText(taskName, { exact: false })).toBeVisible()
		await page.keyboard.press('Escape')
		await expect(card(linked)).toBeFocused()
		await search.fill('')
		await expect(page).toHaveURL(base + '/drive?show=trash')
	}
	await page.setViewportSize({ width: 320, height: 640 })
	await fontStyle.evaluate((node) => node.remove())
	const field = await search.boundingBox()
	const category = await pageDrive.getByRole('combobox', { name: '分类' }).boundingBox()
	assert.ok(
		field && category && Math.abs(field.y - category.y) < 10,
		'ordinary phone search and category stay in the same row',
	)
}

try {
	const { username, password, baseline, attachment } = await setup()
	await page.goto(base + '/drive')
	await page.locator('input[autocomplete="username"]').fill(username)
	await page.locator('input[autocomplete="current-password"]').fill(password)
	await page.getByRole('button', { name: /^(登录|Sign in)$/ }).tap()
	await expect(pageDrive).toBeVisible()
	const fontStyle = await page.addStyleTag({ content: 'html { font-size: 200% !important }' })
	assert.equal(await page.locator('html').evaluate((element) => getComputedStyle(element).fontSize), '32px')
	await page.evaluate(() => {
		window.driveReviewDocument = true
	})
	for (const item of files) await expect(card(item)).toBeEnabled()
	const initialBytes = files.reduce((total, { buffer }) => total + buffer.length, 0)
	await expect(pageDrive.locator('.meter b')).toHaveText(amount(initialBytes))
	await button(pageDrive, '多选管理').tap()
	await button(pageDrive, '全选本页').tap()
	await button(pageDrive, '移入回收站').tap()
	await expect(modal.locator('[data-status="protected"]')).toBeVisible()
	await expect(button(modal, '确认 移入回收站 · 2')).toBeDisabled()
	await modal.getByRole('checkbox').check()
	await button(modal, '确认 移入回收站 · 2').tap()
	await expect(modal.getByRole('status')).toContainText(/完成\s*2\s*\/\s*3/)
	await shot('01-drive-batch-with-protected-file')
	await button(modal, '详情').tap()
	await expect(modal.getByText(taskName, { exact: false })).toBeVisible()
	await button(modal, '移入回收站').tap()
	await expect(button(modal, '确认移入回收站')).toBeDisabled()
	await modal.getByRole('checkbox').check()
	await button(modal, '确认移入回收站').tap()
	await expect(modal).toBeHidden()
	await button(pageDrive, '回收站').tap()
	for (const item of files) await expect(card(item)).toBeEnabled()
	await expect(pageDrive.locator('.meter b')).toHaveText(amount(initialBytes))
	await card(linked).tap()
	const reference = modal.getByText(taskName, { exact: false })
	await expect(reference).toBeVisible()
	await expect(button(modal, '永久删除')).toBeDisabled()
	await reference.scrollIntoViewIfNeeded()
	await shot('02-drive-trash-retains-reference')
	await page.keyboard.press('Escape')
	await expect(card(linked)).toBeFocused()
	await button(pageDrive, '存储空间').tap()
	await expect(pageStorage).toBeVisible()
	await button(pageStorage, '检查回收站').tap()
	const meter = pageStorage.locator('.instrument')
	await expect(meter.getByText('回收站仍占用', { exact: false })).toContainText(amount(initialBytes))
	const afterTrash = await usage()
	assert.equal(afterTrash.original_file_bytes, baseline.original_file_bytes + initialBytes)
	assert.equal(afterTrash.trash_bytes, baseline.trash_bytes + initialBytes)
	assert.equal(afterTrash.trash_count, 3)

	let failedReads = 0
	let failInventory = false
	await page.route(inventoryPath, async (route) => {
		if (!failInventory) return route.continue()
		assert.equal(route.request().method(), 'GET')
		failedReads++
		await route.fulfill({
			status: 503,
			contentType: 'text/html',
			body: 'Lab inventory temporarily unavailable',
		})
	})
	await page.route(executePath, async (route) => {
		const res = await route.fetch({ maxRetries: 0 })
		assert.equal(res.status(), 200)
		const { items } = await res.json()
		assert.equal(items.length, 1)
		assert.equal(items[0].status, 'completed')
		writes.push(Number(items[0].id))
		failInventory = true
		await route.abort('connectionreset')
	})
	await (await reviewPurge(files)).tap()
	await expect(modal.getByRole('status')).toContainText(/0 B\s+已确认释放.*已完成\s*0 \/ 2.*预览时保留\s*1/)
	await expect(modal.getByRole('alert')).toContainText('1 项未处理')
	await shot('03-lost-purge-receipt')
	await button(modal, '完成').tap()
	await expect(pageStorage.getByText('清单不可用')).toBeVisible()
	assert.equal(writes.length, 1)
	assert.equal(failedReads, 1)
	const deleted = copies.find(({ file_id }) => file_id === writes[0])
	assert.ok(deleted)
	const survivor = copies.find((item) => item !== deleted)
	const afterLoss = await usage()
	assert.equal(afterLoss.original_file_bytes, afterTrash.original_file_bytes - deleted.buffer.length)
	assert.equal(afterLoss.trash_bytes, afterTrash.trash_bytes - deleted.buffer.length)
	assert.equal(afterLoss.trash_count, 2)
	await request(`/drive/files/${deleted.file_id}/download`, 'GET', undefined, 404)
	await expect(meter.getByText('回收站仍占用', { exact: false })).toContainText(amount(afterLoss.trash_bytes))
	await shot('04-meter-after-confirmed-server-write')
	await pageStorage.getByText('清单不可用').evaluate((node) => node.scrollIntoView({ block: 'center' }))
	await shot('05-list-failure-after-confirmed-server-write')
	const staleRows = await pageStorage.locator('.unit').count()
	console.log('After successful purge with lost receipt, inventory GET 503:', {
		totalBefore: afterTrash.trash_bytes,
		totalAfter: afterLoss.trash_bytes,
		staleRows,
		deletedRow: await storageRow(deleted).count(),
		writes: writes.length,
	})

	failInventory = false
	await button(pageStorage, '重试').press('Enter')
	await expect(checkbox(deleted)).toHaveCount(0)
	for (const item of [linked, survivor]) {
		await expect(checkbox(item)).toBeEnabled()
		await expect(checkbox(item)).not.toBeChecked()
		await expect(storageRow(item)).toContainText('回收站')
	}
	await expect(button(pageStorage, '文件')).toBeFocused()
	await storageRow(linked).locator('.describe').tap()
	const recoveredReference = storageRow(linked).getByText(taskName, { exact: false })
	await expect(recoveredReference).toBeVisible()
	await recoveredReference.scrollIntoViewIfNeeded()
	await shot('06-list-recovered-reference-and-bytes')
	const original = `/drive/files/${linked.file_id}/download`
	for (const [path, expected] of [
		[original, linked],
		[attachment, linked],
		[`/drive/files/${survivor.file_id}/download`, survivor],
	]) {
		assert.deepEqual(Buffer.from(await (await request(path)).arrayBuffer()), expected.buffer)
	}
	await page.unroute(executePath)
	await page.route(executePath, async (route) => {
		const res = await route.fetch({ maxRetries: 0 })
		const { items } = await res.json()
		assert.equal(items.length, 1)
		assert.equal(items[0].status, 'completed')
		writes.push(Number(items[0].id))
		await route.fulfill({ response: res })
	})
	await (await reviewPurge([linked, survivor])).tap()
	await expect(modal.getByRole('status')).toContainText(
		new RegExp(`${amount(survivor.buffer.length)}\\s+已确认释放`),
	)
	await button(modal, '完成').tap()
	await expect(checkbox(survivor)).toHaveCount(0)
	await expect(checkbox(linked)).toBeEnabled()
	await expect(meter.getByText('回收站仍占用', { exact: false })).toContainText(amount(linked.buffer.length))
	assert.deepEqual(writes, [deleted.file_id, survivor.file_id])
	const end = await usage()
	assert.equal(end.trash_count, 1)
	assert.equal(end.original_file_bytes, baseline.original_file_bytes + linked.buffer.length)
	assert.equal(end.trash_bytes, baseline.trash_bytes + linked.buffer.length)
	assert.deepEqual(Buffer.from(await (await request(attachment)).arrayBuffer()), linked.buffer)
	await page.evaluate(() => history.back())
	await expect(pageDrive).toBeVisible()
	await expect(card(linked)).toBeEnabled()
	for (const item of copies) await expect(card(item)).toHaveCount(0)
	await expect(pageDrive.locator('.meter b')).toHaveText(amount(linked.buffer.length))
	await expect(pageDrive.locator('footer')).toContainText('1 项')
	await shot('07-drive-trash-after-clearing')
	await findInDrive(fontStyle)
	assert.equal(await page.evaluate(() => window.driveReviewDocument), true)
	assert.deepEqual(pageErrors, [])
	assert.equal(staleRows, 0, 'a failed cleanup readback must not show pre-deletion inventory as current')
	console.log(
		engine,
		'320 × 640 Chinese at 200%: verified totals, task reference retained, exactly two deliberate purge writes',
	)
} finally {
	await browser.close()
}
