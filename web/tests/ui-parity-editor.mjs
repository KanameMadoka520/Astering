import { chromium, firefox, webkit, expect } from '@playwright/test'
import { readFileSync } from 'node:fs'
import assert from 'node:assert/strict'

// Input comes only from ui_parity_editor.py and its temporary Rust instance.
const { base, password, project, folder, probe } = JSON.parse(readFileSync(0, 'utf8'))
assert.ok(/^http:\/\/127\.0\.0\.1:\d+$/.test(base) && Number.isSafeInteger(project) && password)
const engine = process.env.ENGINE ?? 'chromium'
const browser = await { chromium, firefox, webkit }[engine].launch({
	executablePath: process.env.BROWSER_PATH,
})
const api = base + '/api/v2'
const errors = []
async function account(width, name) {
	const touch = width < 500
	const ctx = await browser.newContext({
		locale: width === 320 ? 'zh-CN' : 'en-US',
		viewport: { width, height: width === 320 ? 640 : 844 },
		hasTouch: touch,
		isMobile: touch && engine !== 'firefox',
		serviceWorkers: 'block',
	})
	await ctx.route('**/*', (r) => {
		if (new URL(r.request().url()).origin === base) return r.continue()
		errors.push('external')
		return r.abort()
	})
	await ctx.routeWebSocket('**/*', (ws) =>
		new URL(ws.url()).host === new URL(base).host ? ws.connectToServer() : ws.close(),
	)
	const p = await ctx.newPage()
	p.setDefaultTimeout(7500)
	p.on('pageerror', (e) => errors.push(e.name))
	p.on('request', (r) => {
		if (r.resourceType() === 'image' && r.url().includes('/attachments/'))
			errors.push('unauthorized image request')
	})
	const login = await ctx.request.post(api + '/login', { data: { username: name, password } })
	assert.equal(login.status(), 200)
	const headers = { Authorization: 'Bearer ' + (await login.json()).token }
	const me = await ctx.request.get(api + '/user', { headers })
	const uid = (await me.json()).id
	await p.addInitScript(
		({ uid, zh }) => {
			for (const suffix of ['auto', 'zh-CN', 'en'])
				localStorage.setItem('astering.ui.person.' + uid + '.lang.' + suffix, zh ? 'zh-CN' : 'en')
			if (!zh)
				for (const suffix of ['auto', 'dark', 'light', 'stars'])
					localStorage.setItem('astering.ui.person.' + uid + '.theme.' + suffix, 'stars')
		},
		{ uid, zh: width === 320 },
	)
	return { ctx, p, headers }
}

async function run(width) {
	const { ctx, p, headers } = await account(width, 'mapper')
	const zh = width === 320
	const local = (cn, en) => (zh ? cn : en)
	const dialog = p.locator('dialog[open]').last()
	const btn = (cn, en) => dialog.getByRole('button', { name: local(cn, en), exact: true })
	const tap = (n) => (width < 500 ? n.tap() : n.click())
	async function shot(label) {
		await p.screenshot({ path: folder + '/' + width + '-' + label + '.png', animations: 'disabled' })
		const overflow = await dialog
			.locator('.tools,.picker,.editor,.alt-tools')
			.evaluateAll((nodes) => nodes.filter((n) => n.scrollWidth > n.clientWidth + 1).map((n) => n.className))
		assert.deepEqual(overflow, [])
	}
	const task = await ctx.request.post(api + '/projects/' + project + '/tasks', {
		headers,
		data: { title: 'North cabin ' + width },
	})
	assert.equal(task.status(), 201)
	const path = '/tasks/' + (await task.json()).id
	const endpoint = api + path
	const files = []
	for (const i of [1, 2]) {
		const png = await p.evaluate((i) => {
			const canvas = document.createElement('canvas'),
				g = canvas.getContext('2d')
			canvas.width = 480
			canvas.height = 110
			g.fillStyle = i === 1 ? '#182941' : '#ffed00'
			g.fillRect(0, 0, 480, 110)
			g.fillStyle = i === 1 ? '#ffed00' : '#182941'
			g.font = 'bold 54px sans-serif'
			g.fillText('RIDGE / 0' + i, 14, 74)
			return canvas.toDataURL('image/png').split(',')[1]
		}, i)
		const buffer = Buffer.from(png, 'base64')
		const name = 'ridge-' + i + '.png'
		const res = await ctx.request.post(endpoint + '/attachments', {
			headers,
			multipart: { files: { name, mimeType: 'image/png', buffer } },
		})
		assert.equal(res.status(), 201)
		const item = (await res.json()).success[0]
		files.push({ buffer, name, id: item.id, src: '/api/v2' + path + '/attachments/' + item.id })
	}
	const [a, b] = files
	const initial =
		'<p>North <img src="' +
		a.src +
		'" alt="Existing" title="Ridge"></p><p>West <img src="' +
		b.src +
		'" alt=""></p><p>South <img src="' +
		a.src +
		'"></p><p>East</p>'
	const set = await ctx.request.patch(endpoint, {
		headers: { ...headers, 'Content-Type': 'application/json-patch+json' },
		data: [{ op: 'replace', path: '/description', value: initial }],
	})
	assert.equal(set.status(), 200)
	await p.goto(base + path)
	const photos = dialog.locator('.task-body .task-image img')
	await expect(photos.first()).toBeVisible()
	const edit = btn('编辑任务', 'Edit task')
	await tap(edit)
	const editor = dialog.locator('.tiptap')
	await expect(editor).toBeVisible()
	const photo = (n) => editor.locator('.task-image').nth(n)
	const imageAt = (n) => photo(n).locator('img')
	const toolbar = dialog.locator('.editor .tools').first()
	const first = toolbar.locator('button').first()
	await first.focus()
	await p.keyboard.press('ArrowRight')
	const moved = await toolbar.evaluate(
		(n) =>
			Array.from(n.querySelectorAll('button')).filter((b) => b.getClientRects().length)[1] ===
			document.activeElement,
	)
	const stops = await toolbar.evaluate(
		(n) =>
			Array.from(n.querySelectorAll('button')).filter((b) => b.tabIndex === 0 && b.getClientRects().length)
				.length,
	)
	console.log('KEYBOARD', engine, width, { moved, stops })
	if (!probe) {
		assert.equal(stops, 1)
		assert.equal(moved, true)
		await expect(toolbar).toHaveAttribute('role', 'toolbar')
		await p.keyboard.press('Tab')
		assert.equal(await toolbar.evaluate((n) => n.contains(document.activeElement)), false)
		await first.focus()
		await p.keyboard.press('ArrowLeft')
		if (width < 500) {
			const expand = btn('更多格式工具', 'More formatting tools')
			await expect(expand).toBeFocused()
			await p.keyboard.press('Enter')
			await expect(expand).toHaveCount(0)
			await expect(btn('删除线', 'Strike')).toBeVisible()
			await p.keyboard.press('Escape')
			await expect(expand).toBeFocused()
		}
		await p.keyboard.press('Home')
		await expect(first).toBeFocused()
		await p.keyboard.press('End')
		await p.keyboard.press('ArrowRight')
		await expect(first).toBeFocused()
	}
	await tap(imageAt(0))
	const alt = btn('替代文本', 'Alt text')
	if (probe)
		console.log(
			'OBSERVED alt button count',
			await alt.count(),
			'empty alt rendered as',
			await imageAt(1).getAttribute('alt'),
		)
	await tap(btn('链接', 'Link'))
	const href = dialog.getByRole('textbox', { name: local('链接地址', 'Link URL') })
	await expect(href).toBeVisible()
	const focused = await href.evaluate((n) => document.activeElement === n)
	await href.fill('https://example.invalid/synthetic')
	await href.press('Escape')
	if (probe) {
		await p.waitForTimeout(300)
		console.log('OBSERVED link autofocus and retained editor', focused, await editor.count())
		await ctx.close()
		return
	}
	assert.equal(focused, true)
	await expect(href).toHaveCount(0)
	await expect(editor).toBeFocused()
	await expect(editor.locator('a')).toHaveCount(0)
	await expect(imageAt(1)).toHaveAttribute('alt', '')
	await expect(imageAt(2)).toHaveAttribute('alt', a.name)
	const field = dialog.getByRole('textbox', { name: local('图片替代文本', 'Image alt text') })
	async function prompt() {
		await expect(field).toBeVisible()
		await expect(field).toBeFocused()
	}
	const text = 'North / 北坡 "A" & <rock>'
	await tap(imageAt(0))
	await tap(alt)
	await prompt()
	await expect(field).toHaveValue('Existing')
	await field.fill('discard')
	await field.press('Escape')
	await expect(field).toHaveCount(0)
	await expect(imageAt(0)).toHaveAttribute('alt', 'Existing')
	await tap(imageAt(0))
	const before = await imageAt(0).elementHandle()
	await tap(alt)
	await field.fill(text)
	await field.press('Enter')
	await expect(imageAt(0)).toHaveAttribute('alt', text)
	await expect(imageAt(0)).toHaveAttribute('title', 'Ridge')
	assert.equal(await before.evaluate((node) => node.isConnected), true)
	await before.dispose()
	const insert = async (file) => {
		await dialog.getByLabel(local('选择任务附件图片', 'Choose a task image')).selectOption(String(file.id))
		await tap(btn('插入图片', 'Insert image'))
		await prompt()
	}
	await editor.focus()
	await p.keyboard.press('Control+End')
	await insert(b)
	await field.fill('Brook')
	await shot('alt')
	await tap(btn('应用替代文本', 'Apply alt text'))
	await photo(3).scrollIntoViewIfNeeded()
	await expect(imageAt(3)).toHaveAttribute('alt', 'Brook')
	await editor.focus()
	await p.keyboard.press('Control+End')
	await insert(a)
	await field.press('Escape')
	await photo(4).scrollIntoViewIfNeeded()
	await expect(imageAt(4)).toHaveAttribute('alt', '')
	await tap(btn('保存', 'Save'))
	await expect(editor).toHaveCount(0)
	const expected = [text, '', a.name, 'Brook', '']
	async function read(view, comments = false) {
		try {
			await view
				.locator('dialog[open] .task-body .task-image')
				.first()
				.waitFor({ state: 'attached', timeout: 25000 })
		} catch (error) {
			console.log(
				'LOAD FAILED',
				engine,
				width,
				view === p ? 'owner' : 'reader',
				await view.locator('dialog[open]').count(),
				await view.locator('[role="alert"]').count(),
				errors,
			)
			await view.screenshot({ path: folder + '/' + width + '-load-failed.png' })
			throw error
		}
		const images = view.locator('dialog[open] .task-body .task-image img')
		for (const [i, label] of (comments ? [...expected, 'Comment ridge'] : expected).entries()) {
			await view.locator('dialog[open] .task-body .task-image').nth(i).scrollIntoViewIfNeeded()
			await expect(images.nth(i)).toHaveAttribute('alt', label)
		}
	}
	await read(p)
	await tap(btn('编辑描述', 'Edit description'))
	await expect(editor).toBeVisible()
	await editor.focus()
	await p.keyboard.press('Control+Home')
	for (let i = 0; i < 5; i++) await p.keyboard.press('Shift+ArrowRight')
	assert.equal(await p.evaluate(() => getSelection().toString()), 'North')
	await tap(btn('链接', 'Link'))
	await expect(href).toBeFocused()
	await href.fill('https://example.invalid/synthetic')
	await href.press('Enter')
	await expect(editor.locator('a')).toHaveText('North')
	await photo(3).scrollIntoViewIfNeeded()
	await tap(imageAt(3))
	await tap(alt)
	await expect(field).toHaveValue('Brook')
	await field.fill('Stream')
	await field.press('Enter')
	await tap(btn('保存描述', 'Save description'))
	await tap(btn('完成', 'Done'))
	expected[3] = 'Stream'
	await read(p)
	await tap(btn('写评论', 'Write a comment'))
	await insert(b)
	await field.fill('Comment ridge')
	await field.press('Enter')
	await tap(btn('发布评论', 'Post comment'))
	await read(p, true)
	await p.reload()
	await read(p, true)
	const reader = await account(width, 'visitor')
	await reader.p.goto(base + path)
	await read(reader.p, true)
	await expect(reader.p.getByRole('button', { name: local('编辑任务', 'Edit task') })).toHaveCount(0)
	const ownerData = await ctx.request.get(endpoint, { headers })
	const viewerData = await reader.ctx.request.get(endpoint, { headers: reader.headers })
	const html = (await ownerData.json()).description
	assert.equal((await viewerData.json()).description, html)
	assert.ok(html.includes('href="https://example.invalid/synthetic"'))
	assert.ok(!/blob:|data-task-source|<rock>/.test(html))
	const wire = await p.evaluate((html) => {
		const t = document.createElement('template')
		t.innerHTML = html
		return Array.from(t.content.querySelectorAll('img'), (n) => [
			n.getAttribute('src'),
			n.getAttribute('alt'),
		])
	}, html)
	assert.deepEqual(wire, [
		[a.src, text],
		[b.src, ''],
		[a.src, null],
		[b.src, 'Stream'],
		[a.src, ''],
	])
	for (const file of files) {
		const response = await reader.ctx.request.get(base + file.src, { headers: reader.headers })
		assert.equal(response.status(), 200)
		assert.ok((await response.body()).equals(file.buffer))
	}
	await shot('saved')
	await reader.ctx.close()
	await tap(edit)
	await expect(editor).toBeVisible()
	const popup = dialog.getByRole('listbox', { name: local('输入建议', 'Suggestions') })
	const dictionary = () =>
		p.evaluate(
			() => performance.getEntriesByType('resource').filter((r) => r.name.includes('/assets/emojis-')).length,
		)
	await editor.focus()
	await p.keyboard.press('Control+End')
	await p.keyboard.press('Enter')
	await editor.pressSequentially('x:smi')
	await expect(popup).toHaveCount(0)
	assert.equal(await dictionary(), 0)
	await editor.pressSequentially(' :smi', { delay: 35 })
	await expect(popup).toBeVisible()
	await p.keyboard.press('ArrowDown')
	const chosen = await popup.locator('[aria-selected=true] span').innerText()
	assert.ok(chosen.codePointAt(0) > 127)
	await p.keyboard.press('Enter')
	await expect(popup).toHaveCount(0)
	await expect(editor).toContainText('x:smi ' + chosen)
	await p.keyboard.press('Enter')
	await p.keyboard.insertText('Ridge '.repeat(200))
	await p.keyboard.press('Enter')
	await editor.pressSequentially('/head', { delay: 30 })
	await expect(popup).toBeVisible()
	const gap = () =>
		popup.evaluate((list) => {
			const selection = getSelection()
			const r = selection.getRangeAt(0).cloneRange()
			r.setStart(selection.anchorNode, selection.anchorOffset - 5)
			const at = r.getBoundingClientRect(),
				box = list.getBoundingClientRect()
			return {
				x: Math.abs(at.left - box.left),
				y: Math.min(Math.abs(at.bottom - box.top), Math.abs(at.top - box.bottom)),
				anchor: at.top,
				box: box.top,
			}
		})
	await expect.poll(async () => (await gap()).y).toBeLessThan(28)
	const beforeScroll = await gap()
	assert.ok(beforeScroll.x < 28)
	await shot('suggestions')
	const movedBy = await editor.evaluate((el) => {
		const panel = el.closest('dialog .inner')
		const before = panel.scrollTop
		panel.scrollTop += 56
		return panel.scrollTop - before
	})
	assert.ok(movedBy >= 50)
	console.log('SCROLL', engine, width, beforeScroll, await gap())
	await expect.poll(async () => Math.abs((await gap()).anchor - beforeScroll.anchor)).toBeGreaterThan(45)
	await expect.poll(async () => (await gap()).y).toBeLessThan(28)
	await expect.poll(async () => Math.abs((await gap()).box - beforeScroll.box)).toBeGreaterThan(36)
	await p.keyboard.press('Escape')
	await expect(popup).toHaveCount(0)
	await expect(editor).toContainText('/head')
	await p.keyboard.press('Backspace')
	await expect(popup).toBeVisible()
	await tap(popup.getByRole('option').first())
	await expect(editor.locator('h1')).toHaveCount(1)
	await tap(editor.locator('h1'))
	await expect(editor).toBeFocused()
	await editor.pressSequentially(':smi', { delay: 35 })
	await expect(editor.locator('h1')).toHaveText(':smi')
	await expect(popup).toBeVisible()
	const touched = await popup.getByRole('option').first().locator('span').innerText()
	await tap(popup.getByRole('option').first())
	await expect(editor.locator('h1')).toContainText(touched)
	assert.equal(await dictionary(), 1)
	await tap(btn('保存', 'Save'))
	await expect(editor).toHaveCount(0)
	const stored = await ctx.request.get(endpoint, { headers })
	const mixed = (await stored.json()).description
	assert.ok(mixed.includes('x:smi ' + chosen) && mixed.includes('<h1>' + touched + '</h1>'))
	console.log(
		'PASS',
		engine,
		width,
		'inline emoji and slash formats, prefix, keyboard, touch, scroll, persisted Unicode',
	)
	await ctx.close()
	console.log(
		'PASS',
		engine,
		width,
		'toolbar navigation, Escape, five inline images, alt cancellation, comment, reload, shared read and original bytes',
	)
}
try {
	for (const width of [320, 390, 1366]) await run(width)
	assert.deepEqual(errors, [])
} finally {
	await browser.close()
}
