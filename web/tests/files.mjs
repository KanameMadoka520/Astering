import { chromium, webkit, firefox, expect } from '@playwright/test'
import { mkdirSync } from 'node:fs'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
const { LAB_LOGIN, ASTERING_LAB_DIR, ENGINE = 'chromium' } = process.env
assert.ok(LAB_LOGIN && ASTERING_LAB_DIR && process.env.DATABASE_URL?.endsWith('/candidate'))
const url = process.env.LAB_ORIGIN
assert.ok(url && url.startsWith('http://127.0.0.1:'))
const out = ASTERING_LAB_DIR + '/journey/' + ENGINE
mkdirSync(out, { recursive: true })
const browser = await { chromium, webkit, firefox }[ENGINE].launch({
	executablePath: process.env.BROWSER_PATH,
})
async function request(path, data, token) {
	const res = await fetch(url + '/api/v2' + path, {
		redirect: 'error',
		method: data ? 'POST' : 'GET',
		headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) },
		body: data ? JSON.stringify(data) : undefined,
	})
	assert.ok(res.ok, path + ' ' + res.status)
	return await res.json()
}
const errors = []
async function run(width, token, sea) {
	const tag = randomUUID().slice(-6)
	const name = '北坡·校准 ' + tag
	const names = ['观测一' + tag, '观测二' + tag]
	const task = await request('/projects/' + sea + '/tasks', { title: name }, token)
	const origin = url + '/tasks/' + task.id
	const p = await browser.newPage({
		locale: 'zh-CN',
		hasTouch: width < 500,
		viewport: { width, height: width > 500 ? 900 : 730 },
	})
	p.setDefaultTimeout(9500)
	p.on('pageerror', (e) => errors.push(e.message))
	p.on('response', (r) => {
		if (
			r.status() === 401 &&
			new URL(r.url()).pathname === '/api/v2/user/token/refresh' &&
			!r.request().headers().cookie
		)
			return
		if (r.status() >= 400) errors.push([width, r.status(), new URL(r.url()).pathname])
	})
	const dialog = p.locator('dialog[open]').last()
	const button = (str) => p.getByRole('button', { name: str, exact: true })
	const cmd = (str) => dialog.getByRole('button', { name: str, exact: true })
	async function shot(label) {
		await p.screenshot({ path: out + '/files-' + width + '-' + label + '.png' })
		assert(
			await p
				.locator('html,dialog[open],dialog[open] .content')
				.evaluateAll((nodes) => nodes.every((el) => el.scrollWidth <= el.clientWidth + 1)),
			label,
		)
	}
	try {
		await p.goto(origin)
		await p.locator('input[autocomplete=username]').fill('mapper')
		await p.locator('#password').fill(LAB_LOGIN)
		await p.locator('button[type=submit]').click()
		await button('上传附件').waitFor()
		const buffer = Buffer.from(
			await p.evaluate(() => {
				const c = document.createElement('canvas')
				c.width = 640
				c.height = 340
				const ctx = c.getContext('2d')
				ctx.fillStyle = '#ffef00'
				ctx.fillRect(0, 0, 640, 340)
				ctx.fillStyle = '#141617'
				ctx.font = 'bold 80px sans-serif'
				ctx.fillText('ASTER / 16', 50, 215)
				return c.toDataURL('image/png').split(',')[1]
			}),
			'base64',
		)
		const choose = p.waitForEvent('filechooser')
		await button('上传附件').click()
		await (await choose).setFiles(names.map((s) => ({ name: s + '.png', mimeType: 'image/png', buffer })))
		const converted = ENGINE === 'chromium'
		if (converted) await dialog.getByLabel('转成 WebP').check()
		const ext = converted ? '.webp' : '.png'
		await shot('select')
		await cmd('开始上传').click()
		await expect(dialog).toContainText('已上传 2 / 2')
		await cmd('完成').click()
		await button('设为封面 ' + names[0] + ext).click()
		await button('取消封面 ' + names[0] + ext).waitFor()
		await p.locator('.cover img').first().waitFor()
		await p.reload()
		await button('取消封面 ' + names[0] + ext).waitFor()
		const path = '/tasks/' + task.id
		const initial = await request(path, undefined, token)
		const first = initial.attachments.find((f) => f.id === initial.cover_image_attachment_id)
		assert.equal(first.file.name, names[0] + ext)
		await button(names[0] + ext).click()
		await dialog.locator('img').waitFor()
		await shot('preview')
		await cmd('关闭').click()
		await button('取消封面 ' + names[0] + ext).click()
		await button('设为封面 ' + names[0] + ext).waitFor()
		await button('移除附件 ' + names[0] + ext).click()
		await cmd('确认移除').click()
		await expect(p.locator('.files .file')).toHaveCount(1)
		await button('从网盘选择').click()
		await cmd(names[0] + ext).click()
		await cmd('使用所选文件').click()
		await expect(p.locator('.files .file')).toHaveCount(2)
		const refreshed = await request(path, undefined, token)
		assert(!refreshed.cover_image_attachment_id)
		const attached = refreshed.attachments.find((a) => a.file.id === first.file.id)
		assert(attached && attached.id !== first.id)
		const download = p.waitForEvent('download')
		await button('下载 ' + names[0] + ext).click()
		assert.equal((await download).suggestedFilename(), names[0] + ext)
		await shot('attached')
		console.log(
			ENGINE,
			width,
			'batch upload, cover, preview, clear, unlink, reuse Drive original and download passed',
			ext,
		)
	} catch (e) {
		console.log(errors)
		await p.screenshot({ path: out + '/files-' + width + '-error.png' })
		throw e
	} finally {
		await p.close()
	}
}
try {
	const { token } = await request('/login', { username: 'mapper', password: LAB_LOGIN })
	const { items } = await request('/projects?per_page=50', null, token)
	const sea = items.find((p) => p.identifier === 'SEA').id
	for (const width of [1440, 390, 320]) await run(width, token, sea)
	assert.deepEqual(errors, [])
} finally {
	await browser.close()
}
