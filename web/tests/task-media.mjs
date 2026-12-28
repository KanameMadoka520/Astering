import { expect } from '@playwright/test'
import assert from 'node:assert/strict'
import { browser, out, url, ENGINE, LAB_LOGIN, request } from './lab.mjs'
let state
const errors = []
async function run(width, token, sea) {
	const task = await request('/projects/' + sea + '/tasks', { title: '勘测日志 · 参照物' }, token)
	const path = '/tasks/' + task.id,
		endpoint = url + '/api/v2' + path
	const headers = { Authorization: 'Bearer ' + token }
	const p = await browser.newPage({
		locale: 'zh-CN',
		hasTouch: width < 500,
		storageState: state,
		viewport: { width, height: width > 500 ? 900 : 740 },
	})
	p.setDefaultTimeout(11000)
	p.on('pageerror', (e) => errors.push(e.message))
	await p.route('https://outside.invalid/**', (r) => {
		errors.push('external image')
		return r.abort()
	})
	p.on('request', (r) => {
		if (r.resourceType() === 'image' && /\/tasks\/\d+\/attachments\//.test(r.url()))
			errors.push([width, 'unauthenticated image request'])
	})
	let expectingDetached = false
	p.on('response', (r) => {
		if (
			expectingDetached &&
			r.status() === 422 &&
			r.request().method() === 'POST' &&
			r.url() === endpoint + '/comments'
		) {
			expectingDetached = false
			return
		}
		if (r.status() >= 400 && new URL(r.url()).pathname !== '/api/v2/user/token/refresh')
			errors.push([width, r.status(), new URL(r.url()).pathname])
	})
	const modal = p.locator('dialog[open]').last()
	const btn = (name) => modal.getByRole('button', { name, exact: true })
	const photo = modal.locator('.task-body .task-image')
	async function checkPhotos(n) {
		await expect(photo).toHaveCount(n)
		for (let i = 0; i < n; i++) {
			const item = photo.nth(i)
			await item.scrollIntoViewIfNeeded()
			await expect
				.poll(() => item.evaluate((el) => el.querySelector('img')?.naturalWidth ?? 0))
				.toBeGreaterThan(0)
		}
	}
	const editor = modal.getByLabel('任务描述', { exact: true })
	const choose = modal.getByLabel('选择任务附件图片')
	async function shot(label) {
		await p.screenshot({ path: out + '/media-' + width + '-' + label + '.png' })
		const sizes = await p
			.locator('html,dialog[open],dialog[open] .inner,.task-body,.picker')
			.evaluateAll((nodes) => nodes.filter((n) => n.scrollWidth > n.clientWidth + 1).map((n) => n.className))
		assert.deepEqual(sizes, [])
	}
	async function patch(description, aid) {
		const res = await fetch(endpoint, {
			method: 'PATCH',
			headers: { ...headers, 'Content-Type': 'application/json-patch+json' },
			body: JSON.stringify([
				{ op: 'replace', path: '/description', value: description },
				{ op: 'replace', path: '/cover_image_attachment_id', value: aid },
			]),
		})
		assert.equal(res.status, 200)
	}
	async function insert(id) {
		await choose.selectOption({ value: String(id) })
		await btn('插入图片').click()
	}
	try {
		const data = new FormData()
		for (const id of [1, 2, 3]) {
			const bytes = await p.evaluate((k) => {
				const el = document.createElement('canvas')
				el.width = 520
				el.height = 170
				const g = el.getContext('2d')
				g.fillStyle = k === 1 ? '#191a1d' : '#ffed00'
				g.fillRect(0, 0, 520, 170)
				g.fillStyle = k === 1 ? '#ffed00' : '#191a1d'
				g.font = 'bold 62px sans-serif'
				g.fillText('FIELD / 0' + k, 44, 106)
				return el.toDataURL('image/png').split(',')[1]
			}, id)
			data.append(
				'files',
				new Blob([Buffer.from(bytes, 'base64')], { type: 'image/png' }),
				'field-' + id + '.png',
			)
		}
		const upload = await fetch(endpoint + '/attachments', { method: 'POST', headers, body: data })
		assert.equal(upload.status, 201)
		const [a, b, c] = (await upload.json()).success
		const base = '/api/v1' + path + '/attachments/' + a.id
		await patch('<p>地表温度 · 08:00</p><p><img src="' + base + '" alt="地点一"></p><p>西坡 25 米</p>', a.id)
		await p.goto(url + path)
		if (!state) {
			await p.locator('input[autocomplete=username]').fill('mapper')
			await p.locator('#password').fill(LAB_LOGIN)
			await p.locator('button[type=submit]').click()
		}
		await checkPhotos(1)
		await btn('编辑任务').click()
		await expect(editor.locator('.task-image')).toHaveCount(1)
		await editor.focus()
		await p.keyboard.press('Control+End')
		await p.keyboard.type(' / 3.0')
		await insert(b.id)
		await expect(editor.locator('.task-image')).toHaveCount(2)
		await shot('edit')
		await btn('保存').click()
		await checkPhotos(2)
		const current = await request(path, undefined, token)
		assert(current.description.includes('3.0'))
		for (const f of [a, b]) assert(current.description.includes('/api/v2' + path + '/attachments/' + f.id))
		assert(!current.description.includes('blob:'))
		assert(!current.description.includes('data-task-source'))
		assert.equal((current.description.match(/<img src=/g) ?? []).length, 2)
		await btn('写评论').click()
		await insert(a.id)
		await btn('发布评论').click()
		await expect(modal.locator('article .task-body .task-image')).toHaveCount(1)
		await checkPhotos(3)
		await btn('编辑评论').click()
		await insert(b.id)
		await btn('保存评论').click()
		await expect(modal.locator('article .task-body .task-image')).toHaveCount(2)
		await btn('编辑任务').click()
		await editor.locator('.task-image').last().click()
		await btn('从正文移除').click()
		await expect(modal).toContainText('原文件仍保留')
		await btn('保存').click()
		await checkPhotos(3)
		const after = await request(path, undefined, token)
		assert.equal(after.attachments.length, 3)
		assert.equal((after.description.match(/<img/g) ?? []).length, 1)
		await photo.first().scrollIntoViewIfNeeded()
		await shot('view')
		// Toggling the composer must not rebuild another comment's pictures.
		const existing = modal.locator('article .task-body .task-image img').first()
		const picture = await existing.elementHandle()
		await btn('写评论').click()
		await insert(c.id)
		assert.equal(await picture.evaluate((img) => img.isConnected), true, 'comment preview replaced')
		await picture.dispose()
		// A second client removes an attachment while this composer is open.
		const entry = modal.locator('.discussion .entry')
		await expect(entry.locator('.task-image img')).toHaveCount(1)
		const detach = await fetch(endpoint + '/attachments/' + c.id, { method: 'DELETE', headers })
		assert.equal(detach.status, 204)
		expectingDetached = true
		await btn('发布评论').click()
		const warning = entry.getByRole('alert')
		await expect(warning).toContainText('图片附件已移除')
		assert.equal(expectingDetached, false)
		await expect(choose.locator('option[value="' + c.id + '"]')).toHaveCount(0)
		await expect(choose.locator('option[value="' + b.id + '"]')).toHaveCount(1)
		await expect(modal.getByText('field-3.png', { exact: true })).toHaveCount(0)
		await expect(modal.locator('.discussion [role=alert]')).toHaveCount(1)
		await expect(entry.locator('.task-image img')).toHaveCount(1)
		assert.equal((await request(path + '/comments', null, token)).total, 1)
		await warning.scrollIntoViewIfNeeded()
		await shot('removed')
		await entry.getByRole('textbox', { name: '评论正文' }).fill('更换为北站的文字记录')
		await btn('发布评论').click()
		await expect(entry).toHaveCount(0)
		await expect(modal.locator('.discussion article .task-body')).toContainText(['更换为北站的文字记录'])
		assert.equal((await request(path + '/comments', null, token)).total, 2)
		await patch('<p>外部来源<img src="https://outside.invalid/tasks/7/attachments/5" alt="地图"></p>', a.id)
		await p.reload()
		await expect(modal).toContainText('图片缺失或来自外部')
		await btn('编辑任务').click()
		await expect(modal).toContainText('只读方式保留')
		await expect(editor).toHaveCount(0)
		console.log(
			ENGINE,
			width,
			'legacy inline image, local add/remove, image-only comment, removed attachment draft + retry, protected external references passed',
		)
		// Full-page navigation rotates the HttpOnly refresh cookie. Capture it only after the final navigation.
		state = await p.context().storageState()
	} catch (e) {
		await p.screenshot({ path: out + '/media-' + width + '-error.png' })
		console.log(errors)
		throw e
	} finally {
		await p.close()
	}
}
try {
	const { token } = await request('/login', { username: 'mapper', password: LAB_LOGIN })
	for (const width of [1440, 390, 320]) await run(width, token, 9)
	assert.deepEqual(errors, [])
} finally {
	await browser.close()
}
