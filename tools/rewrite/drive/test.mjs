import { createServer } from 'vite'
import { chromium, expect } from '@playwright/test'
import { mkdirSync, mkdtempSync, readFileSync } from 'node:fs'
import assert from 'node:assert/strict'
const { LAB_LOGIN } = process.env
assert.ok(LAB_LOGIN && process.env.DATABASE_URL?.endsWith('/candidate'))
const out = process.env.DRIVE_EVIDENCE ?? mkdtempSync('/tmp/astering-drive-')
mkdirSync(out, { recursive: true })
const server = await createServer({
	logLevel: 'error',
	server: { port: 13985, host: '127.0.0.1', strictPort: true, hmr: false },
})
await server.listen()
const browser = await chromium.launch()
const base = 'http://127.0.0.1:13457'
const tag = process.env.DRIVE_TAG ?? Date.now().toString(36)
assert.match(tag, /^[a-z0-9]{6,12}$/)
const category = '测绘档案' + tag
const path = '/drive?category=' + category
let token
const call = async (path, body, method) => {
	const form = body instanceof FormData
	const res = await fetch(base + '/api/v2' + path, {
		method: method ?? (body ? 'POST' : 'GET'),
		redirect: 'error',
		headers: {
			...(form ? {} : { 'content-type': 'application/json' }),
			...(token ? { Authorization: 'Bearer ' + token } : {}),
		},
		body: form ? body : body ? JSON.stringify(body) : undefined,
	})
	assert.ok(res.ok, path + ' status ' + res.status)
	return res.status === 204 ? null : res.json()
}
const picture = readFileSync('src/art/scene-01.webp')
const names = [
	'高架引桥的设计图纸与道路工程技术说明.pdf',
	'第四组岩层剖面数据.csv',
	'首批采样影像索引.xlsx',
	'观测站·雪线.webp',
	'风向阶梯图.webp',
	'研究日志.txt',
	'地质档案备份.zip',
	'季风窗口分析.webp',
]
const created = []
let attached
const update = (f, other = {}) =>
	call(
		'/drive/files/' + f.file_id,
		{ action: 'edit', category, pinned: false, name: f.file.name, revision: f.revision, ...other },
		'PATCH',
	)
const find = async (name, trash = false) =>
	(await call('/drive/files?search=' + encodeURIComponent(name) + '&trash=' + trash)).files.find(
		(f) => f.file.name === name,
	)
async function seed() {
	token = (await call('/login', { username: 'mapper', password: LAB_LOGIN })).token
	if (process.env.DRIVE_TAG) {
		const res = await call('/drive/files?category=' + category)
		assert.ok(res.total >= 60)
		return
	}
	const pid = (await call('/projects', { title: '归档计划 ' + tag })).id
	const task = (await call('/projects/' + pid + '/tasks', { title: '观测站 · 测绘归档' })).id
	for (let i = 64; i >= 0; i--) {
		const form = new FormData()
		const name = names[i] ?? '随访测量 · ' + (i + 1).toString().padStart(2, '0') + '.txt'
		const payload = name.endsWith('.webp')
			? picture
			: Buffer.from(
					name.endsWith('.pdf')
						? '%PDF-1.6\n'
						: name.endsWith('.zip')
							? 'PK\x03\x04\x00\x00\x02'
							: 'Lab artifact ' + i,
				)
		form.append('file', new Blob([payload]), name)
		const f = await call('/drive/files', form)
		created.push(f.file_id)
		const edited = await update(f, { pinned: i === 0 || i === 3 })
		if (i === 3) {
			const attachment = await call('/drive/files/' + f.file_id + '/attach', {
				task_id: task,
				revision: edited.revision,
			})
			attached = '/tasks/' + task + '/attachments/' + attachment.id
		}
	}
}
const errors = []
async function check(width, height) {
	const page = await browser.newPage({
		locale: 'zh-CN',
		timezoneId: 'Asia/Shanghai',
		viewport: { width, height },
		hasTouch: width < 580,
		isMobile: width < 580,
		acceptDownloads: true,
	})
	page.setDefaultTimeout(7500)
	let posts = 0,
		refresh = 0,
		intercept = ''
	const patches = []
	await page.route('**/*', async (route) => {
		const req = route.request()
		const url = new URL(req.url())
		if (url.origin !== base) return route.abort()
		if (url.pathname.startsWith('/api/')) {
			if (url.pathname.endsWith('/token/refresh')) refresh++
			if (req.method() === 'POST' && url.pathname.endsWith('/drive/files')) {
				posts++
				assert.ok(req.headers().authorization)
				if (intercept === 'expired')
					return route.fulfill({ status: 401, contentType: 'application/json', body: '{}' })
				if (intercept === 'cancel') {
					await new Promise((r) => setTimeout(r, 1400))
					return route.abort()
				}
			}
			if (req.method() === 'PATCH' && url.pathname.includes('/drive/files/')) {
				patches.push({ path: url.pathname, body: req.postDataJSON() })
				if (intercept === 'lost') {
					await route.fetch()
					return route.abort()
				}
			}
			return route.continue()
		}
		const response = await route.fetch({ url: 'http://127.0.0.1:13985' + url.pathname + url.search })
		return route.fulfill({ response })
	})
	page.on('pageerror', (err) => errors.push(err.message))
	page.on('response', (response) => {
		if (response.status() >= 400 && !response.url().endsWith('/token/refresh'))
			console.log('HTTP', response.status(), new URL(response.url()).pathname)
	})
	const root = page.locator('.browser')
	const button = (name) => root.getByRole('button', { name, exact: true })
	const dialog = page.locator('dialog[open]')
	const command = (name) => dialog.getByRole('button', { name, exact: true })
	const cards = root.locator('[data-file]')
	async function capture(name) {
		await page.evaluate(() => document.fonts.ready)
		await page.waitForTimeout(200)
		await page.screenshot({ path: out + '/drive-' + width + '-' + name + '.png' })
		const result = await page.evaluate(() => {
			const roots = [
				...document.querySelectorAll(
					'.browser, .results, .drive-ui .inner, .drive-ui footer, .drive-ui header, .bulk',
				),
			]
			return {
				overflow: roots.map((r) => Math.max(0, r.scrollWidth - r.clientWidth)),
				cards: document.querySelectorAll('[data-file]').length,
				images: document.querySelectorAll('[src^="blob:"]').length,
			}
		})
		console.log(width, name, result)
		assert.ok(
			result.overflow.every((v) => v <= 1),
			name,
		)
	}
	async function ready() {
		await expect(cards.first()).toBeEnabled()
	}
	async function reopen() {
		await page.goto(base + path)
		await ready()
	}
	const choose = async (...files) => root.locator('input[type=file]').setInputFiles(files)
	try {
		await page.goto(base + path)
		await page.locator('input[autocomplete=username]').fill('mapper')
		await page.locator('#password').fill(LAB_LOGIN)
		await page.locator('button[type=submit]').click()
		await ready()
		await expect(cards).toHaveCount(60)
		await root.locator('img[src^="blob:"]').first().waitFor()
		await capture('grid')
		await button('列表视图').click()
		await capture('list')
		await button(names[3]).click()
		await dialog.getByRole('link', { name: /观测站/ }).waitFor()
		await capture('usage')
		const file = page.waitForEvent('download')
		await command('下载文件').click()
		const download = await file
		assert.equal(download.suggestedFilename(), names[3])
		assert.deepEqual(readFileSync(await download.path()), picture)
		await command('移入回收站').click()
		await expect(command('确认移入回收站')).toBeDisabled()
		await dialog.getByRole('checkbox').check()
		await capture('trash-confirm')
		await command('返回').click()
		await command('关闭').click()
		await button('网格视图').click()
		await button('多选管理').click()
		await button('全选本页').click()
		await capture('batch')
		await button('下一页').click()
		await expect(cards).toHaveCount(5)
		await expect(button('退出多选')).toHaveCount(0)
		await button('上一页').click()
		await expect(cards).toHaveCount(60)
		await ready()
		await button('多选管理').click()
		await button(names[3]).click()
		await button(names[4]).click()
		await button('移入回收站').click()
		await dialog.getByRole('checkbox').waitFor()
		await capture('protection')
		await expect(dialog.getByText('仍在使用，先解除引用。')).toBeVisible()
		await command('取消').click()
		await button('退出多选').click()
		if (width === 320 || width === 390) {
			await page.evaluate(() => {
				localStorage.setItem('astering.ui.lang', 'en')
				localStorage.setItem('astering.ui.theme', 'stars')
			})
			await reopen()
			await capture('english')
			await button('Select').click()
			await button('Select page').click()
			await capture('english-batch')
		}
		if (width !== 1440) return
		const stamp = Date.now().toString(36)
		const png = await page.evaluate(() => {
			const c = document.createElement('canvas')
			c.width = 640
			c.height = 480
			const ctx = c.getContext('2d')
			ctx.fillStyle = '#ffef00'
			ctx.fillRect(0, 0, 640, 480)
			ctx.fillStyle = '#171819'
			ctx.font = 'bold 80px sans-serif'
			ctx.fillText('ASTERING / 3', 50, 240)
			return c.toDataURL('image/png').split(',')[1]
		})
		const a = { name: stamp + '-image.png', mimeType: 'image/png', buffer: Buffer.from(png, 'base64') }
		const b = { name: stamp + '-text.txt', mimeType: 'text/plain', buffer: Buffer.from('Lab transcript') }
		const img = stamp + '-image.webp'
		await choose(a, b)
		await dialog.getByText('转成 WebP').click()
		await capture('upload')
		const cdp = await page.context().newCDPSession(page)
		const throttle = async (latency) =>
			cdp.send('Network.emulateNetworkConditions', {
				offline: false,
				latency,
				downloadThroughput: -1,
				uploadThroughput: latency ? 12000 : -1,
			})
		await cdp.send('Network.enable')
		await throttle(700)
		await command('开始上传').click()
		await dialog.getByText(/100%.*\/s/).waitFor()
		await capture('progress')
		await throttle(0)
		await command('完成').click()
		intercept = ''
		await ready()
		const f = await find(img),
			g = await find(b.name)
		assert.ok(f && g)
		created.push(f.file_id, g.file_id)
		assert.equal(f.file.mime, 'image/webp')
		const record = (id) => root.locator('[data-file="' + id + '"]')
		await button(img).click()
		await dialog.getByLabel('文件名', { exact: true }).fill(stamp + '-改名.webp')
		await dialog.getByLabel('分类', { exact: true }).fill(stamp)
		await dialog.getByRole('checkbox').check()
		await command('保存修改').click()
		await expect(dialog).toHaveCount(0)
		await ready()
		const named = await find(stamp + '-改名.webp')
		assert.equal(named.pinned, true)
		assert.equal(named.category, stamp)
		const search = root.getByRole('searchbox')
		await search.fill(stamp)
		await expect(cards).toHaveCount(2)
		await button('多选管理').click()
		await button('全选本页').click()
		await button('设置分类').click()
		await dialog.getByLabel('新分类').fill('资料 ' + stamp)
		await command('确认 设置分类 · 2').click()
		await command('完成').click()
		await ready()
		assert.equal((await find(b.name)).category, '资料 ' + stamp)
		await button('多选管理').click()
		await record(g.file_id).click()
		await button('置顶').last().click()
		const outside = await find(b.name)
		await update(outside, { category: stamp })
		await command('确认 置顶 · 1').click()
		await dialog.getByText('文件已变更，请刷新后重新选择。').waitFor()
		await capture('conflict')
		await command('完成').click()
		await ready()
		await button('多选管理').click()
		await record(g.file_id).click()
		await button('置顶').last().click()
		intercept = 'lost'
		const checkpoint = patches.length
		await command('确认 置顶 · 1').click()
		await dialog.getByText(/未收到可靠回执/).waitFor()
		intercept = ''
		assert.equal(patches.length, checkpoint + 1)
		await command('完成').click()
		await ready()
		assert.equal((await find(b.name)).pinned, true)
		await button('多选管理').click()
		await button('全选本页').click()
		await button('移入回收站').click()
		await dialog.getByRole('checkbox').check()
		await command('确认 移入回收站 · 2').click()
		await command('完成').click()
		await expect(cards).toHaveCount(0)
		assert.ok(patches.slice(-2).every((p) => p.body.confirm === false))
		await button('回收站').click()
		await search.fill(stamp)
		await expect(cards).toHaveCount(2)
		await ready()
		await record(g.file_id).click()
		await command('永久删除').click()
		const confirm = dialog.getByRole('textbox')
		await confirm.fill(b.name.toUpperCase())
		await expect(command('确认永久删除')).toBeDisabled()
		await confirm.fill(b.name)
		await command('确认永久删除').click()
		await expect(cards).toHaveCount(1)
		await ready()
		await button('多选管理').click()
		await button('全选本页').click()
		await button('恢复').click()
		await command('确认 恢复 · 1').click()
		await command('完成').click()
		await expect(cards).toHaveCount(0)
		assert.ok(await find(stamp + '-改名.webp'))
		await reopen()
		const before = posts,
			renewals = refresh
		intercept = 'expired'
		await choose(b)
		await command('开始上传').click()
		await dialog.getByText(/无权操作/).waitFor()
		assert.equal(posts, before + 1)
		assert.equal(refresh, renewals + 1)
		await command('完成').click()
		intercept = 'cancel'
		await choose(a, b)
		await command('开始上传').click()
		await expect.poll(() => posts).toBe(before + 2)
		await command('停止上传').click()
		await command('完成').click()
		await page.waitForTimeout(100)
		assert.equal(posts, before + 2)
		assert.deepEqual(errors, [])
	} finally {
		await page.close()
	}
}
try {
	console.log('Isolated fixture', tag, out)
	await seed()
	for (const [w, h] of [
		[1440, 900],
		[390, 844],
		[320, 640],
		[768, 1024],
	])
		await check(w, h)
	assert.deepEqual(errors, [])
} finally {
	if (errors.length) console.log(errors)
	// Only dispose files seeded by this invocation. Never infer ownership from
	// a search term, a page, or the user's existing selection.
	if (created.length) {
		if (attached) await call(attached, null, 'DELETE')
		for (const id of created) {
			const locate = async (trash) =>
				(await call('/drive/files?file_id=' + id + '&trash=' + trash)).files?.find((f) => f.file_id === id)
			let item = (await locate(false)) ?? (await locate(true))
			if (!item) continue
			const usages = await call('/drive/files/' + id + '/usages')
			if (usages?.length) continue
			if (!item.trashed_at || Date.parse(item.trashed_at) < 1)
				item = await update(item, { action: 'trash', confirm: false })
			await update(item, { action: 'purge', confirm: true, confirm_name: item.file.name })
		}
	}
	await browser.close()
	await server.close()
}
