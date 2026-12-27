import assert from 'node:assert/strict'
import { expect as baseExpect } from '@playwright/test'
import { browser, out, url, ENGINE, LAB_LOGIN, request } from './lab.mjs'
const expect = baseExpect.configure({ timeout: 11000 })
const owner = 'mapper'
const body = Array.from(
	{ length: 5 },
	(_, g) =>
		'<h2>观测阶段 ' +
		(g + 1) +
		'</h2><p>测量要求说明 ' +
		(g + 1) +
		'</p><ul data-type="taskList">' +
		Array.from(
			{ length: 20 },
			(_, i) =>
				'<li data-type="taskItem" data-task-id="line_' +
				g +
				'_' +
				i +
				'" data-checked="false"><label><input type="checkbox"><span></span></label><div><p>第 ' +
				(i + 1) +
				' 号轨道</p></div></li>',
		).join('') +
		'</ul>',
).join('')
const errors = []
const states = new Map()
async function run(width, sea, token, writer) {
	const task = await request(
		'/projects/' + sea + '/tasks',
		{ title: '归档 100 组记录 · ' + width, description: body },
		token,
	)
	const route = '/tasks/' + task.id,
		endpoint = url + '/api/v2' + route
	const read = async () => (await request(route, null, token)).description
	const patch = async (html, bearer, source) => {
		const res = await fetch(endpoint + source, {
			method: 'PATCH',
			redirect: 'error',
			headers: { 'Content-Type': 'application/json-patch+json', Authorization: 'Bearer ' + bearer },
			body: JSON.stringify([{ op: 'replace', path: source ? '/comment' : '/description', value: html }]),
		})
		assert.ok(res.ok, 'Synthetic edit rejected: ' + res.status)
	}
	let patches = 0
	async function enter(name) {
		const page = await browser.newPage({
			locale: 'zh-CN',
			hasTouch: width < 500,
			storageState: states.get(name),
			viewport: { width, height: width > 500 ? 820 : 740 },
		})
		page.setDefaultTimeout(11000)
		page.on('pageerror', (e) => errors.push(e.name))
		page.on('request', (req) => {
			const target = new URL(req.url())
			if (target.origin !== url && !['blob:', 'data:'].includes(target.protocol)) errors.push('external')
			if (req.url() === endpoint && req.method() === 'PATCH') {
				if (name !== owner) errors.push('read-only mutation')
				patches++
				const ops = req.postDataJSON()
				if (!ops.some((op) => op.op === 'test' && op.path === '/description')) errors.push('no precondition')
			}
		})
		await page.goto(url + route)
		if (!states.has(name)) {
			await page.locator('input[autocomplete=username]').fill(name)
			await page.locator('#password').fill(LAB_LOGIN)
			await page.locator('button[type=submit]').click()
		}
		await expect(page.locator('.discussion')).toBeVisible()
		states.set(name, await page.context().storageState())
		return page
	}
	const p = await enter(owner)
	const panel = p.locator('dialog.detail .description'),
		button = (name, area = panel) => area.getByRole('button', { name, exact: true })
	const editor = panel.getByRole('textbox', { name: '任务描述', exact: true })
	const snap = async (label) => {
		await p.screenshot({ path: out + '/stages-' + width + '-' + label + '.png', animations: 'disabled' })
		const sizes = await p
			.locator('html,dialog.detail,.description,.description .editor,.description .tools,.discussion .entry')
			.evaluateAll((nodes) =>
				nodes.filter((n) => n.scrollWidth > n.clientWidth + 1).map((n) => n.className || n.tagName),
			)
		assert.deepEqual(sizes, [])
	}
	const count = async () =>
		p.evaluate(
			(task) =>
				Object.keys(localStorage).filter(
					(name) => name.startsWith('editorDraft-v2:') && name.endsWith(':task-description-' + task),
				).length,
			task.id,
		)
	try {
		await expect(panel.locator('.group')).toHaveCount(5)
		await expect(panel.locator('.step')).toHaveCount(20)
		await panel.getByRole('button', { name: /观测阶段 2/ }).click()
		await expect(panel.locator('.step')).toHaveCount(40)
		const check = panel.locator('[data-step="21"]')
		await check.click()
		await expect(check).toBeChecked()
		await expect(button('编辑描述')).toBeEnabled()
		assert.match(await read(), /data-task-id="line_1_1" data-checked="true"/)
		await panel.scrollIntoViewIfNeeded()
		await panel.locator('.commands').first().scrollIntoViewIfNeeded()
		await snap('check')
		await button('查看原文').click()
		await expect(panel.locator('input[type=checkbox]')).toHaveCount(100)
		await expect(panel).toContainText('测量要求说明 5')
		await expect(panel.locator('input[type=checkbox]').nth(21)).toBeChecked()
		await panel.locator('input[type=checkbox]').first().click()
		await expect(panel.locator('input[type=checkbox]').first()).toBeChecked()
		await button('编辑描述').click()
		await expect(editor.locator('li[data-checked]')).toHaveCount(100)
		await editor.fill('现场记录')
		await expect.poll(count).toBe(1)
		await button('保存描述').click()
		await expect(panel.getByRole('status')).toContainText('已保存')
		await expect.poll(count).toBe(0)
		await editor.press('End')
		await button('插入阶段模板').click()
		await expect(editor.locator('li[data-checked]')).toHaveCount(4)
		const bounds = await editor
			.locator('li[data-checked]')
			.first()
			.evaluate((node) => [
				node.querySelector('input').getBoundingClientRect().top,
				node.querySelector('p').getBoundingClientRect().top,
			])
		assert.ok(Math.abs(bounds[0] - bounds[1]) <= 12, 'Misaligned editor checkbox')
		if (width < 500) {
			await expect(button('插入表格')).toBeHidden()
			await button('更多格式工具').click()
			await expect(button('插入表格')).toBeVisible()
			await button('收起格式工具').click()
		}
		await button('保存描述').click()
		await expect(panel.getByRole('status')).toContainText('已保存')
		const receipt = await read()
		assert.equal(new Set(Array.from(receipt.matchAll(/data-task-id="([^"]+)"/g), (m) => m[1])).size, 4)
		await panel.locator('.editor').scrollIntoViewIfNeeded()
		await snap('template')
		await editor.fill('我的版本')
		await patch('<p>同事正在修改</p>', writer, '')
		await button('保存描述').click()
		await expect(panel.locator('.compare')).toContainText('同事正在修改')
		await expect(editor).toContainText('我的版本')
		assert.equal(await read(), '<p>同事正在修改</p>')
		assert.equal(await count(), 1)
		await panel.locator('.compare').scrollIntoViewIfNeeded()
		await snap('overlap')
		p.once('dialog', (d) => d.accept())
		await button('核对后使用草稿').click()
		await expect(panel.getByRole('status')).toContainText('已保存')
		assert.match(await read(), /我的版本/)
		assert.equal(await count(), 0)
		await editor.fill('新一段随笔')
		let guard = false
		p.once('dialog', async (d) => {
			guard = true
			await d.dismiss()
		})
		await p.locator('dialog.detail button[aria-label=关闭]').first().click()
		await expect.poll(() => guard).toBe(true)
		await expect(editor).toContainText('新一段随笔')
		if (width === 1366) {
			const start = patches
			await editor.dispatchEvent('compositionstart', { data: '新' })
			await p.waitForTimeout(5400)
			assert.equal(start, patches)
			await editor.dispatchEvent('compositionend', { data: '新' })
			await expect(panel.getByRole('status')).toContainText('已保存')
			assert.equal(start + 1, patches)
		}
		await editor.fill('保留我的本机草稿')
		p.once('dialog', (d) => d.accept())
		await p.locator('dialog.detail button[aria-label=关闭]').first().click()
		await expect(panel).toHaveCount(0)
		await p.goto(url + route)
		await button('查看草稿').click()
		await expect(editor).toContainText('保留我的本机草稿')
		await button('保存描述').click()
		await expect(panel.getByRole('status')).toContainText('已保存')
		await button('完成').click()
		await expect(panel).toContainText('保留我的本机草稿')
		const area = p.locator('.discussion'),
			action = (name) => button(name, area)
		const draft = area.getByRole('textbox', { name: '评论正文' })
		await action('写评论').click()
		await draft.fill('清单中的第三条已核对')
		await action('取消').click()
		await action('写评论').click()
		await expect(draft).toContainText('第三条')
		await draft.press('End')
		await action('勾选清单').click()
		await expect(draft.locator('li[data-checked]')).toHaveCount(1)
		await action('发布评论').click()
		await expect(area.locator('article')).toHaveCount(1)
		await area.locator('article input[type=checkbox]').click()
		await expect(area.locator('article input[type=checkbox]')).toBeChecked()
		const comment = (await request(route + '/comments', null, token)).items[0]
		assert.match(comment.comment, /data-checked="true"/)
		await action('引用评论').click()
		await expect(draft.locator('blockquote')).toContainText('第三条')
		await draft.press('Control+End')
		await draft.press('Enter')
		await draft.pressSequentially('Confirmed')
		await action('发布评论').click()
		await expect(area.locator('article')).toHaveCount(2)
		const list = (await request(route + '/comments', null, token)).items
		assert.ok(list.some((c) => c.comment.includes('data-comment-id="' + comment.id + '"')))
		await area.locator('blockquote button').first().click()
		await expect(area.locator('article[data-comment="' + comment.id + '"]')).toBeFocused()
		await p.goto(url + route + '#comment-' + comment.id)
		await expect(area.locator('aside')).toContainText('第三条')
		await action('关闭原评论').click()
		await action('编辑评论').first().click()
		await draft.fill('我的编辑')
		const id = list.find((c) => c.comment.includes('Confirmed'))?.id
		assert.ok(id)
		for (const row of list) await patch('<p>来自另一窗口</p>', token, '/comments/' + row.id)
		await action('保存评论').click()
		await expect(area.locator('.entry .task-body')).toContainText('来自另一窗口')
		await expect(draft).toContainText('我的编辑')
		await area.locator('.entry').scrollIntoViewIfNeeded()
		await snap('comment')
		p.once('dialog', (d) => d.accept())
		await action('保存评论').click()
		await expect(area.locator('.entry')).toHaveCount(0)
		if (width === 1366) {
			await button('编辑描述').click()
			await editor.press('End')
			await button('@ 提及成员').click()
			await panel.getByRole('searchbox').fill('editor')
			await panel.locator('.mention button').filter({ hasText: '@editor' }).click()
			await expect(editor).toContainText('@editor')
			await button('保存描述').click()
			await expect(panel.getByRole('status')).toContainText('已保存')
			assert.match(await read(), /mention-user data-id="editor"/)
			await button('完成').click()
			await expect(panel.locator('[data-member]')).toHaveText('@editor')
			await button('编辑描述').click()
			await expect(editor).toContainText('@editor')
			await button('完成').click()
		}
		states.set(owner, await p.context().storageState())
		const reader = await enter('reader')
		await expect(reader.locator('.description')).toContainText('保留我的本机草稿')
		await expect(reader.locator('.description button').filter({ hasText: '编辑描述' })).toHaveCount(0)
		await reader.close()
		assert.deepEqual(errors, [])
		console.log(
			ENGINE,
			width,
			'100-item checklist, phases, conflict with second writer, draft, comment quote and read permissions',
			patches,
		)
	} catch (e) {
		await p.screenshot({ path: out + '/stages-' + width + '-issue.png' })
		console.log(errors)
		throw e
	} finally {
		await p.close()
	}
}
try {
	const { token } = await request('/login', { username: owner, password: LAB_LOGIN })
	const { token: writer } = await request('/login', { username: 'editor', password: LAB_LOGIN })
	const sea = (await request('/projects?per_page=50', null, token)).items.find(
		(v) => v.identifier === 'SEA',
	).id
	for (const width of [1366, 390, 320]) await run(width, sea, token, writer)
} finally {
	await browser.close()
}
