import { chromium, firefox, webkit, expect as baseExpect } from '@playwright/test'
import { mkdirSync, mkdtempSync } from 'node:fs'
import assert from 'node:assert/strict'
const { LAB_LOGIN, LAB_ORIGIN: backend, ENGINE: engine = 'chromium', BROWSER_PATH } = process.env
assert.ok(
	LAB_LOGIN &&
		(process.env.DATABASE_URL?.endsWith('/candidate') ||
			/^postgres:\/\/\/rehearsal_[0-9a-f]{12}_b$/.test(process.env.DATABASE_URL)) &&
		/^http:\/\/127\.0\.0\.1:\d+$/.test(backend),
)
const expect = baseExpect.configure({ timeout: 15000 })
const base = backend
const out = process.env.STORAGE_EVIDENCE ?? mkdtempSync('/tmp/astering-storage-')
mkdirSync(out, { recursive: true })
const browser = await { chromium, firefox, webkit }[engine].launch({
	executablePath: BROWSER_PATH,
})
const errors = []
const context = () =>
	browser.newContext({
		locale: 'zh-CN',
		timezoneId: 'Asia/Shanghai',
		serviceWorkers: 'block',
	})
const desktop = await context()
const phone = await browser.newContext({
	locale: 'zh-CN',
	timezoneId: 'Asia/Shanghai',
	serviceWorkers: 'block',
	hasTouch: true,
	isMobile: engine !== 'firefox',
})
let token
const call = async (path, body, method) => {
	const response = await fetch(backend + '/api/v2' + path, {
		method: method || (body ? 'POST' : 'GET'),
		redirect: 'error',
		headers: {
			'content-type': 'application/json',
			...(token ? { Authorization: 'Bearer ' + token } : {}),
		},
		body: body ? JSON.stringify(body) : undefined,
	})
	assert.ok(response.ok, path + ' ' + response.status)
	return response.status === 204 ? null : response.json()
}

const stamp = '盘点-' + String(Date.now()).slice(-8)
const title = '个人记录 • ' + stamp
async function upload(name, text) {
	const form = new FormData()
	form.append('file', new Blob([text], { type: 'text/plain' }), name)
	const uploaded = await fetch(backend + '/api/v2/drive/files', {
		method: 'POST',
		headers: { Authorization: 'Bearer ' + token },
		body: form,
	})
	assert.equal(uploaded.status, 200)
	const { file_id } = await uploaded.json()
	assert.ok(Number.isSafeInteger(file_id) && file_id > 0)
	return file_id
}
async function seed() {
	token = (await call('/login', { username: 'mapper', password: LAB_LOGIN })).token
	const project = await call('/projects', { title: '隔离测试 ' + stamp })
	const task = await call('/projects/' + project.id + '/tasks', {
		title: '资料清点 · ' + stamp,
	})
	const held = await upload(stamp + '-正在使用的资料.txt', 'linked')
	const orphan = await upload(stamp + '-可移除的复盘文档.txt', 'batch')
	const conflict = await upload(stamp + '-其他窗口写入.txt', 'edited')
	const attachment = '/drive/files/' + held + '/attach'
	await call(attachment, { revision: 1, task_id: task.id })
	return { held, orphan, conflict, task: task.id }
}
async function check(w, h, test) {
	const page = await (w < 580 ? phone : desktop).newPage()
	await page.setViewportSize({ width: w, height: h })
	page.setDefaultTimeout(30000)
	const { held, orphan, conflict, task } = test
	const root = page.locator('.storage-ui')
	const dialog = page.locator('dialog[open]').last()
	const button = (name) => root.getByRole('button', { name, exact: true })
	const match = (name) => dialog.getByRole('button', { name })
	const item = (id) => root.locator('[data-item="file:' + id + '"]')
	const chat = (id) => root.locator('[data-item="conversation:' + id + '"]')
	const choose = (id) => item(id).getByRole('checkbox')
	const input = (name) => root.getByLabel(name, { exact: true })

	let posted = 0
	let external = 0
	let breakPreview = w === 1366
	let partial = w === 1366
	const actual = []
	page.on('pageerror', (err) => errors.push(err.message))
	page.on('response', async (r) => {
		const path = new URL(r.url()).pathname
		if (path.startsWith('/api/v2/user/storage')) {
			const control = await r.headerValue('cache-control')
			if (!control?.includes('no-store') || !r.ok()) errors.push([r.status(), path])
			if (path.endsWith('/execute')) {
				posted++
				const result = await r.json()
				actual.push(result.freed_bytes)
			}
		}
	})
	await page.route('**/*', async (r) => {
		if (new URL(r.request().url()).origin !== base) {
			external++
			return r.abort()
		}
		const path = new URL(r.request().url()).pathname
		if (path.endsWith('/user/storage/files') && partial) {
			partial = false
			const response = await r.fetch({ maxRedirects: 0 })
			const json = await response.json()
			return r.fulfill({ response, json: { ...json, complete: false } })
		}
		if (path.endsWith('/cleanup/preview')) {
			// Reject any cleanup request for an item not created by this run.
			const { items } = r.request().postDataJSON()
			for (const entry of items) {
				if (![String(held), String(orphan), String(conflict), test.chat].includes(entry.id)) {
					errors.push('fixture scope')
					return r.abort()
				}
			}
		}
		if (path.endsWith('/cleanup/preview') && breakPreview) {
			breakPreview = false
			const response = await r.fetch({ maxRedirects: 0 })
			const data = await response.json()
			data.items[0].id = 'invalid-target'
			return r.fulfill({ response, json: data })
		}
		return r.continue()
	})
	async function capture(name) {
		await page.evaluate(() => document.fonts.ready)
		await page.waitForTimeout(170)
		await page.screenshot({
			path: out + '/storage-' + w + '-' + name + '.png',
		})
		const overflow = await page.evaluate(() =>
			[
				...document.querySelectorAll(
					'body,.storage-ui,.storage-ui .shell,.meter,.inventory,.key,.record,.tabs,.method,.filters,.describe,.review,.selected,.storage-ui .action,.storage-ui .summary,dialog[open],dialog[open] .inner,dialog[open] footer,.browser .mast',
				),
			]
				.filter((el) => el.clientHeight && el.scrollWidth > el.clientWidth + 1)
				.map((el) => [el.className, el.scrollWidth - el.clientWidth]),
		)
		console.log(w, name, overflow)
		assert.deepEqual(overflow, [])
		assert.deepEqual(errors, [])
		assert.equal(external, 0)
	}
	async function showPreview() {
		const broken = breakPreview
		await button('预览清理').click()
		if (broken) {
			await expect(dialog.getByRole('alert')).toContainText('预览不可用')
			assert.equal(posted, 0)
			await capture('unverified')
			await match(/重新预览/).click()
		}
		await dialog.locator('.estimate').waitFor()
	}
	async function erase() {
		await match(/继续确认/).click()
		const confirm = match(/永久删除/)
		await expect(dialog.locator('input[type=checkbox]')).toBeFocused()
		await expect(confirm).toBeDisabled()
		await dialog.locator('input[type=checkbox]').check()
		await expect(confirm).toBeDisabled()
		await dialog.locator('input[type=text]').fill('DELETE')
		await capture(test.chat ? 'chat-confirm' : 'confirm')
		await confirm.click()
		await match(/^完成$/).waitFor()
		await expect(match(/^完成$/)).toBeFocused()
		await capture(test.chat ? 'chat-deleted' : 'deleted')
		await match(/^完成$/).click()
		await expect(button(test.chat ? '会话' : '文件')).toBeFocused()
	}
	async function englishPhone() {
		const account = await call('/user')
		await page.evaluate((id) => {
			for (const suffix of ['zh-CN', 'auto', 'en'])
				localStorage.setItem('astering.ui.person.' + id + '.lang.' + suffix, 'en')
			for (const suffix of ['auto', 'light', 'dark', 'stars'])
				localStorage.setItem('astering.ui.person.' + id + '.theme.' + suffix, 'stars')
		}, account.id)
		await page.setViewportSize({ width: 320, height: 640 })
		await page.emulateMedia({ reducedMotion: 'reduce' })
		await page.reload()
		await expect(button('Rescan')).toBeEnabled()
		await expect(page.locator('html')).toHaveAttribute('data-tone', 'stars')
		await expect(input('Search files')).toBeInViewport({ ratio: 1 })
		await capture('en-320')
		await button('Filters').tap()
		await input('Sort').selectOption('preview_bytes')
		await expect(input('Sort')).toHaveValue('preview_bytes')
		await capture('en-320-sort')
		await button('Reset').tap()
		await expect(input('Sort')).toBeHidden()
		await expect(button('Files')).toBeFocused()
		await choose(held).check()
		await expect(choose(held)).toBeInViewport({ ratio: 1 })
		await button('Review').tap()
		await expect(dialog).toContainText('Still in use')
		await capture('en-320-protected')
		await match(/^Cancel$/).tap()
		await expect(button('Review')).toBeFocused()
		await page.addStyleTag({ content: ':root { font-size: 200% }' })
		await button('Breakdown').tap()
		await button('Show all').tap()
		await capture('en-320-zoom')
		await button('Filters').tap()
		await capture('en-320-zoom-sort')
	}
	async function acrossPages() {
		const prefix = 'Pages-' + stamp
		for (let i = 0; i < 26; i++) await upload(prefix + '-' + i + '.txt', 'a')
		await button('文件').click()
		await input('搜索文件名').fill(prefix)
		const summary = root.locator('.summary [role=status]')
		await expect(summary).toContainText('26 项')
		const first = root.locator('.record').first().getByRole('checkbox')
		await first.check()
		await button('下一页').press('Enter')
		await expect(summary).toContainText('2 / 2')
		await expect(first).not.toBeChecked()
		await first.check()
		await expect(root.locator('.selected [role=status]')).toContainText('已选 2 / 50')
		await button('上一页').press('Enter')
		await expect(summary).toContainText('1 / 2')
		await expect(first).toBeChecked()
		await button('筛选与排序').click()
		await button('重置').click()
		await expect(button('预览清理')).toHaveCount(0)
	}
	try {
		await page.goto(base + '/drive')
		await page.locator('input[autocomplete=username],.browser').first().waitFor()
		if (await page.locator('input[autocomplete=username]').count()) {
			await page.locator('input[autocomplete=username]').fill('mapper')
			await page.locator('#password').fill(LAB_LOGIN)
			await page.locator('button[type=submit]').click()
			await page.locator('input[autocomplete=username]').waitFor({ state: 'hidden' })
			if (new URL(page.url()).pathname !== '/drive') await page.goto(base + '/drive')
		}
		const go = page.locator('.browser').getByRole('button', { name: '存储空间' })
		await go.waitFor()
		await capture('drive')
		await go.click()
		await root.locator('.disk').waitFor()
		await expect(button('重新清点')).toBeEnabled()
		if (w === 1366) {
			await expect(root.getByRole('status').filter({ hasText: '未能清点全部文件' })).toBeVisible()
			await expect(root).not.toContainText('无法读取的会话')
		}
		await capture('meter')
		if (w === 1366) {
			await choose(held).check()
			await button('会话').click()
			await expect(input('搜索会话标题')).toBeVisible()
			await expect(button('预览清理')).toHaveCount(0, { timeout: 1000 })
			await button('文件').click()
			await expect(choose(held)).not.toBeChecked()
		}
		if (w === 320 || w === 390) {
			await expect(input('搜索文件名')).toBeInViewport({ ratio: 1 })
			const expand = button('占用明细')
			await expect(expand).toHaveAttribute('aria-expanded', 'false')
			await expand.tap()
			await expect(expand).toHaveAttribute('aria-expanded', 'true')
			const docs = root.getByRole('button', { name: /文档.*100\.0%/ })
			await expect(docs).toBeVisible()
			await button('显示全部').tap()
			await expect(root.getByRole('button', { name: /加密设置/ })).toBeDisabled()
			await capture('breakdown')
			await choose(held).check()
			await docs.press('Enter')
			await expect(button('文件')).toBeFocused()
			await expect(input('文件类型')).toHaveValue('documents')
			await expect(input('文件范围')).toHaveValue('active')
			await expect(button('预览清理')).toHaveCount(0)
			await expect(choose(held)).not.toBeChecked()
		}
		const searched = page.waitForResponse((response) => {
			const url = new URL(response.url())
			return url.pathname.endsWith('/user/storage/files') && url.searchParams.get('q') === stamp
		})
		await input('搜索文件名').fill(stamp)
		assert.equal((await searched).status(), 200)
		await item(held).locator('.describe').click()
		await expect(item(held).locator('.more')).toContainText('使用位置')
		await item(held).scrollIntoViewIfNeeded()
		await capture('linked')
		await button('筛选与排序').click()
		await input('排序').selectOption('name')
		await expect(choose(held)).toBeEnabled()
		await choose(held).check()
		if (w === 1366) {
			await choose(orphan).check()
			await choose(conflict).check()
		}
		await capture('selected')
		await showPreview()
		await expect(dialog).toContainText('仍在使用')
		await capture('protected')
		if (w !== 1366) {
			if (w === 320) await page.keyboard.press('Escape')
			else await match(/^取消$/).click()
			await expect(button('预览清理')).toBeFocused()
			await button('取消').click()
			await expect(button('文件')).toBeFocused()
			assert.equal(posted, 0)
		} else {
			await call('/drive/files/' + conflict + '/attach', {
				revision: 1,
				task_id: task,
			})
			await match(/确认清理/).click()
			await match(/^完成$/).waitFor()
			await capture('mixed')
			await expect(dialog.getByRole('status')).toContainText('已完成 1 / 2')
			await expect(dialog.getByRole('status')).toContainText('预览时保留 1')
			await expect(dialog).toContainText('变化')
			assert.equal(posted, 2)
			assert.deepEqual(actual, [0, 0])
			await match(/^完成$/).click()
			await expect(button('重新清点')).toBeEnabled()
			await input('文件范围').selectOption('trash')
			await expect(choose(orphan)).toBeEnabled()
			await choose(orphan).check()
			await showPreview()
			await erase()
			assert.equal(posted, 3)
			assert.equal(actual.at(-1), 5)
			const check = await call('/user/storage/files?q=' + encodeURIComponent(stamp))
			assert.equal(check.total, 2)
			assert.ok(check.items.every((item) => !item.trash))
		}
		const chatRow = await call('/ai/conversations', { title: title + ' ' + w })
		test.chat = chatRow.id
		await button('会话').click()
		await input('搜索会话标题').fill(title + ' ' + w)
		await expect(chat(chatRow.id).getByRole('checkbox')).toBeEnabled()
		await chat(chatRow.id).getByRole('checkbox').check()
		await expect(chat(chatRow.id).getByRole('checkbox')).toBeInViewport({ ratio: 1 })
		await capture('chats')
		await showPreview()
		await expect(dialog).toContainText('网盘原件')
		await erase()
		const result = await call('/user/storage/conversations?q=' + encodeURIComponent(title + ' ' + w))
		assert.equal(result.total, 0)
		if (w === 390) await englishPhone()
		if (w === 2048) await acrossPages()
		assert.equal(posted, w === 1366 ? 4 : 1)
		assert.ok(actual.at(-1) > 0)
	} catch (e) {
		await page.screenshot({ path: out + '/storage-' + w + '-error.png' })
		console.log('Errors', errors, new URL(page.url()).pathname)
		throw e
	} finally {
		await page.close()
	}
}
try {
	console.log('Storage evidence', out)
	const fixture = await seed()
	for (const [w, h] of [
		[1366, 720],
		[320, 640],
		[390, 844],
		[768, 915],
		[900, 845],
		[2048, 1070],
	])
		await check(w, h, fixture)
	assert.deepEqual(errors, [])
} finally {
	await browser.close()
}
