import { base, api, account, browser, project, errors, folder, engine } from './ui-parity-context.mjs'
import { expect } from '@playwright/test'
import assert from 'node:assert/strict'

const path = '/projects/' + project
const writer = await account(1366, 'mapper')
const reader = await account(1366, 'visitor')
const touch = await account(320, 'mapper')
const { p } = writer
async function request(path, data, method = data ? 'POST' : 'GET') {
	const res = await writer.ctx.request.fetch(api + path, {
		headers: writer.headers,
		method,
		data,
	})
	assert.ok(res.ok(), path + ' ' + res.status())
	return res.json()
}

try {
	await request('/user/settings/general', { frontend_settings: { default_view: 'list' } }, 'PATCH')
	const { views } = await request(path)
	const list = views.find((v) => v.view_kind === 'list')
	const table = views.find((v) => v.view_kind === 'table')
	const second = await request(path + '/views', { title: 'Second list', view_kind: 'list' })
	const other = await request('/projects', { title: 'West cabin' })
	const otherList = other.views.find((v) => v.view_kind === 'list')
	const ids = []
	for (const [title, day, priority] of [
		['Alpha samples', '17', 4],
		['Bravo samples', '23', 2],
		['Charlie samples', '11', 3],
	]) {
		const task = await request(path + '/tasks', { title, priority, due_date: '2030-01-' + day + 'T09:00:00Z' })
		ids.push(String(task.id))
	}
	const initial = [...ids].reverse()
	const due = [ids[2], ids[0], ids[1]]
	const link = (v, suffix = '') => base + '/projects/' + v.project_id + '/' + v.id + suffix
	const select = (page) => page.getByRole('combobox', { name: 'Sort', exact: true })
	const order = (page, entries) => expect.poll(() => page.locator('[data-open]').evaluateAll(
		(nodes) => nodes.map((node) => node.getAttribute('data-open')),
	)).toEqual(entries)
	await p.goto(link(list))
	await expect(select(p)).toHaveValue('position')
	await order(p, initial)
	await select(p).selectOption('due_date')
	await order(p, due)
	assert.equal(new URL(p.url()).searchParams.get('sort_by'), 'due_date')

	await p.goto(link(otherList))
	await expect(select(p)).toHaveValue('position')
	await p.reload()
	const reads = []
	p.on('request', (r) => {
		const url = new URL(r.url())
		if (r.method() === 'GET' && url.pathname.endsWith(path + '/views/' + list.id + '/tasks')) reads.push(url)
	})
	const toggle = p.getByRole('button', { name: 'Toggle sidebar' })
	if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click()
	const rail = p.locator('#rail .shortcuts a').filter({ hasText: 'North ridge' }).first()
	await rail.click()
	await expect.poll(() => new URL(p.url()).pathname).toBe(path + '/' + list.id)
	await order(p, due)
	await expect(select(p)).toHaveValue('due_date')
	assert.equal(reads.length, 1)
	assert.match(reads[0].pathname, /^\/api\/v2\//)
	assert.deepEqual(reads[0].searchParams.getAll('sort_by'), ['due_date'])
	await p.goto(link(second))
	await expect(select(p)).toHaveValue('position')
	await p.goto(link(list, '?sort=priority:desc'))
	await expect(select(p)).toHaveValue('priority')
	await order(p, [ids[0], ids[2], ids[1]])
	await p.goto(link(list))
	await order(p, due)
	await p.goto(link(table))
	await expect(select(p)).toHaveValue('index')
	await p.getByRole('button', { name: 'Columns', exact: true }).click()
	const columns = p.getByRole('dialog', { name: 'Columns' })
	await columns.getByRole('checkbox', { name: 'Priority', exact: true }).check()
	await columns.getByRole('button', { name: 'Close', exact: true }).click()
	await expect(p.getByRole('cell', { name: 'Urgent', exact: true })).toBeVisible()
	await select(p).selectOption('priority')
	await order(p, [ids[0], ids[2], ids[1]])
	await p.reload()
	await expect(select(p)).toHaveValue('priority')
	await expect(p.getByRole('cell', { name: 'Urgent', exact: true })).toBeVisible()
	await p.screenshot({ path: folder + '/priority.png' })
	await p.goto(link(list))
	await order(p, due)
	const stored = await p.evaluate(() => Object.entries(localStorage).filter(([key]) =>
		key.startsWith('astering-list-order:v1:'),
	))
	assert.equal(stored.length, 1)
	await reader.p.addInitScript((entries) => {
		for (const [key, value] of entries) localStorage.setItem(key, value)
	}, stored)
	await reader.p.goto(link(list))
	await expect(select(reader.p)).toHaveValue('position')
	await order(reader.p, initial)
	const english = ['Unset', 'Low', 'Medium', 'High', 'Urgent', 'Do now']
	const chinese = ['未设置', '低', '中', '高', '紧急', '立即处理']
	const samples = []
	for (const done of [false, true]) {
		for (const priority of english.keys()) {
			const title = 'Priority sample ' + (done ? 'closed ' : 'open ') + priority
			const task = await request(path + '/tasks', { title, priority, done })
			assert.equal(Boolean(task.done), done)
			samples.push(task)
		}
	}
	for (const [page, labels, display, priority, status, dismiss] of [
		[p, english, 'Columns', 'Priority', 'Status', 'Close'],
		[touch.p, chinese, '显示列', '优先级', '状态', '关闭'],
	]) {
		await page.goto(link(table, '?s=Priority%20sample'))
		const picker = page.getByRole('dialog', { name: display, exact: true })
		await page.getByRole('button', { name: display, exact: true }).click()
		await picker.getByRole('checkbox', { name: priority, exact: true }).check()
		await picker.getByRole('checkbox', { name: status, exact: true }).uncheck()
		await picker.getByRole('button', { name: dismiss, exact: true }).click()
		await expect(page.getByRole('columnheader').filter({ hasText: priority })).toHaveCount(1)
		await expect(page.getByRole('columnheader').filter({ hasText: status })).toHaveCount(0)
		for (const task of samples) {
			const row = page.locator('[data-row="' + task.id + '"]')
			await expect(row.getByRole('cell', { name: labels[task.priority ?? 0], exact: true })).toBeVisible()
		}
		await page.screenshot({ path: folder + '/priorities-' + priority + '.png' })
	}
	assert.deepEqual(errors, [])
	console.log('PASS', engine, 'list sorting through sidebar after reload, one v2 read, explicit legacy URL, independent table and list views, second account, bilingual priorities for completed and open tasks')
} finally {
	await browser.close()
}
