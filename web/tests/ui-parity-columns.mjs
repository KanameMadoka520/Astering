import { base, api, account, browser, project, errors, folder, engine } from './ui-parity-context.mjs'
import { expect } from '@playwright/test'
import assert from 'node:assert/strict'

const path = '/projects/' + project
const owner = await account(1366, 'mapper')
async function request(path, data) {
	const res = await owner.ctx.request.fetch(api + path, {
		headers: owner.headers,
		method: data ? 'POST' : 'GET',
		data,
	})
	assert.ok(res.ok(), path + ' ' + res.status())
	return res.json()
}

async function run(width) {
	const zh = width === 320
	const writer = zh ? await account(width, 'mapper') : owner
	const reader = await account(width, 'visitor')
	const { p } = writer
	const { views } = await request(path)
	const view = views.find((v) => v.view_kind === 'kanban')
	const list = views.find((v) => v.view_kind === 'list')
	const board = path + '/views/' + view.id
	const refill = await request(board + '/buckets', { title: 'Refill ' + width })
	const full = await request(board + '/buckets', { title: 'At capacity ' + width, limit: 1 })
	await request(path + '/tasks', { title: 'Occupant ' + width, bucket_id: full.id })
	const task = await request(path + '/tasks', { title: 'Replace samples ' + width })
	const onBoard = base + path + '/' + view.id
	const press = (node) => (zh ? node.tap() : node.click())
	const card = (page) => page.locator('[data-open="' + task.id + '"]')
	const column = (page) => page.getByRole('combobox', { name: zh ? '栏目' : 'Column', exact: true })
	const details = (page) => page.getByRole('dialog', { name: zh ? '任务详情' : 'Task details' })
	const move = details(p).getByRole('button', { name: zh ? '移动任务' : 'Move task', exact: true })
	const stored = async (target) => {
		const data = await request(board + '/buckets/tasks')
		const membership = data.items.filter((l) => l.tasks?.some((t) => t.id === task.id)).map((l) => l.id)
		assert.deepEqual(membership, [target])
	}
	await p.goto(onBoard)
	await expect(card(p)).toBeVisible({ timeout: 20000 })
	await press(card(p))
	await expect(column(p)).toHaveValue(String(view.default_bucket_id))
	await expect(column(p).locator('option[value="' + full.id + '"]')).toHaveAttribute('disabled', '')
	await column(p).selectOption(String(refill.id))
	await expect(move).toBeEnabled()
	await stored(view.default_bucket_id)
	await p.screenshot({ path: folder + '/' + width + '-picker.png' })
	await press(move)
	await expect(details(p).locator('.where')).toHaveText(refill.title)
	await expect(column(p)).toHaveValue(String(refill.id))
	await expect(details(p).getByRole('button', { name: zh ? '标记完成' : 'Mark complete', exact: true })).toBeVisible()
	await expect(details(p).getByRole('button', { name: zh ? '截止日期' : 'Due date', exact: true })).toBeVisible()
	await stored(refill.id)
	await p.reload()
	await expect(column(p)).toHaveValue(String(refill.id))
	await press(details(p).getByRole('button', { name: zh ? '关闭' : 'Close', exact: true }))
	await expect(p.locator('[data-lane="' + refill.id + '"]').locator(card(p))).toBeVisible()

	await p.goto(base + path + '/' + list.id)
	await press(card(p))
	await expect(details(p)).toBeVisible()
	await expect(column(p)).toHaveCount(0)

	const alternate = await request(path + '/views', {
		title: 'Alternate ' + width,
		view_kind: 'kanban',
		bucket_configuration_mode: 'manual',
	})
	const alternateEndpoint = path + '/views/' + alternate.id
	const alternateLanes = (await request(alternateEndpoint + '/buckets')).items
	await p.goto(base + path + '/' + alternate.id)
	assert.ok(alternateLanes.length)
	await press(card(p))
	await expect(column(p).locator('option')).toHaveCount(alternateLanes.length)
	await expect(column(p).locator('option[value="' + refill.id + '"]')).toHaveCount(0)

	await reader.p.goto(onBoard)
	if (zh) await press(reader.p.locator('[data-station="' + refill.id + '"]'))
	await press(card(reader.p))
	await expect(details(reader.p)).toBeVisible()
	await expect(column(reader.p)).toHaveCount(0)
	await stored(refill.id)
	await reader.ctx.close()
	if (zh) await writer.ctx.close()
	console.log('PASS', engine, width, 'column picker, capacity, explicit commit, reload, list and read-only state')
}

try {
	for (const width of [1366, 320]) await run(width)
	assert.deepEqual(errors, [])
} finally {
	await browser.close()
}
