import { base, api, account, browser, project, errors, folder, engine } from './ui-parity-context.mjs'
import { expect } from '@playwright/test'
import assert from 'node:assert/strict'

async function run(width) {
	const zh = width === 320
	const actor = await account(width, 'mapper', 850)
	const { p } = actor
	const tap = (node) => (zh ? node.tap() : node.click())
	const request = async (path, data, method = data ? 'POST' : 'GET') => {
		const res = await actor.ctx.request.fetch(api + path, { headers: actor.headers, method, data })
		assert.ok(res.ok(), path + ' ' + res.status())
		return res.json()
	}
	const dest = await request('/projects', { title: 'Link station ' + width, identifier: 'LINK' + width })
	await request('/projects/' + dest.id + '/users', { username: 'visitor', permission: 0 })
	let host = await request('/projects/' + project + '/tasks', { title: 'Relationship anchor ' + width })
	await request('/user/settings/general', { frontend_settings: { quick_add_magic_mode: 'vikunja' } }, 'PATCH')
	const source = '/tasks/' + host.id
	const details = p.getByRole('dialog', { name: zh ? '任务详情' : 'Task details' })
	const add = details.getByRole('button', { name: zh ? '添加关联' : 'Add link', exact: true })
	const input = details.getByRole('searchbox', { name: zh ? '搜索要关联的任务' : 'Search tasks to link' })
	const kind = details.getByRole('combobox', { name: zh ? '对方是此任务的' : 'Relationship' })
	const preview = p.locator('dialog.drive-ui[open]')
	const confirm = preview.getByRole('button', { name: zh ? /确认添加/ : /^Create/ })
	const relatedTitle = 'Check fuel ' + width
	const lookupTitle = 'Daily reading ' + width
	const [local, remote] = await Promise.all([
		request('/projects/' + project + '/tasks', { title: lookupTitle + ' local' }),
		request('/projects/' + dest.id + '/tasks', { title: lookupTitle + ' remote' }),
	])
	assert.equal(local.project_id, project)
	assert.equal(remote.project_id, dest.id)
	await p.goto(base + source)
	await tap(add)
	await input.fill(lookupTitle)
	const results = details.locator('.links .composer .entry')
	await expect(results).toHaveCount(3)
	await expect(results.nth(0)).toContainText(lookupTitle + ' local')
	await expect(results.nth(1)).toContainText(dest.title)
	await expect(results.nth(1)).toContainText(dest.identifier + '-' + remote.index)
	await kind.selectOption('subtask')
	await input.fill(relatedTitle + ' !4 *Equipment @visitor +' + dest.identifier)
	if (zh) await tap(results.filter({ hasText: '新建并关联任务' }))
	else await input.press('Enter')
	await expect(preview.getByText(dest.title, { exact: true }).first()).toBeVisible()
	const label = 'Equipment'
	await expect(preview).toContainText(relatedTitle)
	await expect(preview).toContainText('!4')
	await expect(preview).toContainText(label)
	await expect(preview).toContainText('@visitor')
	await preview.getByRole('checkbox').check()
	await tap(confirm)
	await expect(preview.getByRole('heading', { name: zh ? '任务已创建' : 'Tasks created', exact: true })).toBeVisible()
	const complete = await request(source)
	const linked = complete.related_tasks.subtask.find((task) => task.title === relatedTitle)
	assert.ok(linked)
	const stored = await request('/tasks/' + linked.id)
	assert.equal(stored.project_id, dest.id)
	assert.equal(stored.priority, 4)
	assert.ok(stored.labels.some((entry) => entry.title === label))
	assert.ok(stored.assignees.some((entry) => entry.username === 'visitor'))
	assert.deepEqual(stored.related_tasks.parenttask.map((entry) => entry.id), [host.id])
	await tap(preview.getByRole('button', { name: zh ? '关闭' : 'Close', exact: true }).last())
	const link = details.locator('.links').getByRole('button', { name: new RegExp('^' + relatedTitle) })
	await expect(link).toBeVisible()
	await expect(link).toContainText(dest.title)
	await p.screenshot({ path: folder + '/linked-' + width + '.png' })
	await p.reload()
	await expect(link).toContainText(dest.title)
	await tap(link)
	await expect.poll(() => new URL(p.url()).pathname).toBe('/tasks/' + stored.id)
	await request('/user/settings/general', { frontend_settings: { quick_add_magic_mode: 'disabled' } }, 'PATCH')
	await p.goto(base + source)
	await tap(add)
	await kind.selectOption('subtask')
	await input.fill('Literal text *Keep !4')
	await input.press('Enter')
	await tap(confirm)
	await expect(preview).toHaveCount(0)
	host = await request(source)
	const literal = host.related_tasks.subtask.find((task) => task.title === 'Literal text *Keep !4')
	assert.ok(literal)
	assert.equal(literal.priority ?? 0, 0)
	await actor.ctx.close()
	console.log('PASS', engine, width, 'current project ordering, result identifiers, cross-project linked creation and literal mode')
}
try {
	for (const width of [1366, 320]) await run(width)
	assert.deepEqual(errors, [])
} finally {
	await browser.close()
}
