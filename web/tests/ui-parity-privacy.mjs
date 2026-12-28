import { base, api, account, browser, project, errors, folder, engine } from './ui-parity-context.mjs'
import { expect } from '@playwright/test'
import assert from 'node:assert/strict'

async function run(width) {
	const zh = width === 320
	const actor = await account(width, 'mapper', 805)
	const other = await account(1366, 'mapper')
	const { p } = actor
	const tap = (node) => (zh ? node.tap() : node.click())
	const request = async (path, data, method = data ? 'POST' : 'GET', via = actor) => {
		const res = await via.ctx.request.fetch(api + path, { headers: via.headers, method, data })
		assert.ok(res.ok(), path + ' ' + res.status())
		return res.json()
	}
	const path = '/projects/' + project
	const { views } = await request(path)
	const mask = p.getByRole('button', { name: zh ? '截图脱敏' : 'Mask for screenshot', exact: true })
	const preview = p.getByRole('dialog', { name: zh ? '隐私截图预览' : 'Private screenshot preview', exact: true })
	const unmask = preview.getByRole('button', { name: zh ? '恢复真实内容' : 'Restore real content', exact: true })
	const writes = []
	const exports = []
	let downloads = 0
	p.on('download', () => downloads++)
	p.on('requestfailed', (request) => {
		if (['stylesheet', 'script', 'document'].includes(request.resourceType()))
			console.log('Resource load failure', width, request.resourceType(), request.failure()?.errorText)
	})
	p.on('request', (request) => {
		const url = new URL(request.url())
		if (url.pathname.startsWith('/api/v2/user/export')) exports.push(url.pathname)
		if (['POST', 'PATCH', 'PUT', 'DELETE'].includes(request.method()) && !url.pathname.includes('/refresh'))
			writes.push(url.pathname)
	})
	for (const kind of ['list', 'kanban']) {
		const view = views.find((v) => v.view_kind === kind)
		const original = 'Original private test ' + width + ' ' + kind
		const changed = 'Changed private test ' + width + ' ' + kind
		const task = await request(path + '/tasks', { title: original, description: '<p>Draft sensitive fixture</p>' })
		const taskPath = '/tasks/' + task.id
		const card = p.locator('[data-open="' + task.id + '"]')
		const href = base + path + '/' + view.id + '?s=' + encodeURIComponent('private test ' + width + ' ' + kind)
		await p.goto(href)
		await expect(card).toHaveText(original, { timeout: 20000 })
		const newName = zh ? '新建任务' : 'New task'
		const drawer = p.getByRole('dialog', { name: newName })
		const title = drawer.getByLabel(zh ? '任务标题' : 'Task title', { exact: false })
		const draft = 'Retained draft ' + width
		const enable = async () => {
			if (zh && kind === 'kanban')
				await tap(p.getByRole('button', { name: '显示设置', exact: true }))
			await tap(mask)
			await expect(unmask).toBeVisible()
		}
		if (kind === 'list') {
			await tap(p.getByRole('button', { name: newName, exact: true }).first())
			await title.fill(draft)
			await tap(drawer.getByRole('button', { name: zh ? '关闭' : 'Close', exact: true }))
		}
		await enable()
		await expect(preview).toContainText(zh ? '示例项目' : 'Example project')
		await expect(card).toHaveCount(0)
		await expect(p.locator('body')).not.toContainText(original)
		await expect(p.locator('body')).not.toContainText('North ridge')
		await expect(p.locator('body')).not.toContainText('Draft sensitive fixture')
		await expect(p.locator('body')).not.toContainText(draft)
		await expect(p).toHaveTitle('Astering')
		await p.keyboard.press('Control+k')
		await p.keyboard.press('g')
		await p.keyboard.press('o')
		await expect(p).toHaveURL(href)
		await expect(p.locator('dialog[open]')).toHaveCount(1)
		const identity = p.getByRole('button', { name: zh ? '账户与显示' : 'Account and display', exact: true, includeHidden: true })
		await identity.evaluate((button) => button.focus())
		await expect(unmask).toBeFocused()
		await expect(p.locator('a[href^="/user/settings/data-export"], a[href^="/user/export/download"]')).toHaveCount(0)
		await request(taskPath, { title: changed }, 'PATCH', other)
		await expect(p.locator('body')).not.toContainText(changed)
		await p.screenshot({ path: folder + '/masked-' + kind + '-' + width + '.png' })
		await tap(unmask)
		await expect(card).toHaveText(changed)
		if (zh && kind === 'kanban')
			await expect(p.getByRole('button', { name: '显示设置', exact: true })).toBeFocused()
		else await expect(mask).toBeFocused()
		if (kind === 'list') {
			await tap(p.getByRole('button', { name: newName, exact: true }).first())
			await expect(title).toHaveValue(draft)
			await tap(drawer.getByRole('button', { name: zh ? '关闭' : 'Close', exact: true }))
		}
		await enable()
		await p.keyboard.press('Escape')
		await expect(card).toHaveText(changed)
		assert.equal((await request(taskPath)).description, '<p>Draft sensitive fixture</p>')
	}
	assert.deepEqual(writes, [])
	assert.deepEqual(exports, [])
	assert.equal(downloads, 0)
	await actor.ctx.close()
	await other.ctx.close()
	console.log('PASS', engine, width, 'masked board and list hide titles and export entry, block shortcuts, retain drafts after remote update and perform no writes or exports')
}
try {
	for (const width of [1366, 320]) await run(width)
	assert.deepEqual(errors, [])
} finally {
	await browser.close()
}
