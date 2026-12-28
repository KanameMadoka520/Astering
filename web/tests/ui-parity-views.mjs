import { base, api, account, browser, project, errors, folder, engine, probe } from './ui-parity-context.mjs'
import { expect } from '@playwright/test'
import assert from 'node:assert/strict'
const path = '/projects/' + project
const writer = await account(1366, 'mapper', 920)
async function request(suffix, data, method = data ? 'POST' : 'GET') {
	const r = await writer.ctx.request.fetch(api + suffix, { method, headers: writer.headers, data })
	assert.ok(r.ok(), suffix + ' ' + r.status())
	return r.json()
}
const views = (await request(path)).views
// New projects start with a fixed open-only list. Keep it intact and add an unfiltered list.
views.unshift(await request(path + '/views', { title: 'All work', view_kind: 'list' }))
const url = (kind) => base + path + '/' + views.find((v) => v.view_kind === kind).id
const create = (title, extra = {}) => request(path + '/tasks', { title, ...extra })
const due = await create('Test meeting overdue', { due_date: '2020-03-07T04:30:00Z', priority: 4 })
const missing = await create('Test meeting undated')
const done = await create('Test closed')
const other = await create('Other closed')
for (const task of [done, other]) await request('/tasks/' + task.id, { done: true }, 'PATCH')
async function run({ ctx, p }, width) {
	const zh = width === 320
	const press = (l) => (zh ? l.tap() : l.click())
	const row = (task) => p.locator('[data-open="' + task.id + '"]').first()
	const board = views.find((view) => view.view_kind === 'kanban')
	const reveal = async (task) => {
		if (!zh || new URL(p.url()).pathname !== path + '/' + board.id) return
		const lane = task.id === done.id || task.id === other.id ? board.done_bucket_id : board.default_bucket_id
		await press(p.locator('[data-station="' + lane + '"]'))
	}
	const visible = async (task, others = []) => {
		await reveal(task)
		await expect(row(task))
			.toBeVisible({ timeout: 15000 })
			.catch(async (e) => {
				console.log('failed to reveal', task.id, new URL(p.url()).search, reads.at(-1)?.toString(), errors)
				await p.screenshot({ path: folder + '/failed-' + width + '.png' })
				throw e
			})
		for (const other of others) await expect(row(other)).toHaveCount(0)
	}
	const show = () => press(p.getByRole('button', { name: zh ? /^(筛选|搜索与筛选任务)$/ : /^Filter$/ }))
	const clear = () => press(p.getByRole('button', { name: zh ? '清除筛选' : 'Clear filters', exact: true }))
	const dialog = p.getByRole('dialog')
	const expression = dialog.getByLabel(zh ? '筛选条件' : 'Filter expression', { exact: true })
	const submit = () => press(dialog.getByRole('button', { name: zh ? '显示结果' : 'Show results' }))
	const reads = []
	p.on('request', (r) => {
		if (r.url().includes(path + '/views/') && r.method() === 'GET') reads.push(new URL(r.url()).searchParams)
	})
	p.on('requestfailed', (r) => {
		if (!r.failure()?.errorText.includes('ABORT'))
			console.log('failed', r.resourceType(), r.failure()?.errorText)
	})
	p.on('response', (r) => {
		if (r.status() >= 400) console.log('request status', new URL(r.url()).pathname, r.status())
	})
	for (const kind of ['list', 'table', 'kanban']) {
		console.log(engine, width, kind, 'begin')
		await p.goto(url(kind) + '?filter=done%3Dtrue&s=Test')
		await reveal(done)
		await expect(row(done))
			.toBeVisible({ timeout: 15000 })
			.catch(async (err) => {
				console.log(
					'read request',
					reads.at(-1)?.get('filter'),
					reads.at(-1)?.get('q'),
					await p
						.locator('.ba-board')
						.innerText({ timeout: 1500 })
						.catch(() => 'absent board'),
					await p
						.locator('[data-open]')
						.evaluateAll((nodes) => nodes.map((node) => node.getAttribute('data-open'))),
				)
				throw err
			})
		if (probe) {
			console.log(
				'probe',
				kind,
				'other visible',
				await row(other).count(),
				'open visible',
				await row(missing).count(),
				'request',
				reads.at(-1)?.get('filter'),
				reads.at(-1)?.get('q'),
			)
			continue
		}
		if (kind === 'kanban') {
			const collection = await request(
				path + '/views/' + board.id + '/buckets/tasks?filter=done%3Dtrue&q=Test',
			)
			assert.deepEqual(
				collection.items.flatMap((l) => l.tasks?.map((t) => t.id) ?? []),
				[done.id],
			)
		}
		await visible(done, [other, due, missing])
		assert.equal(reads.at(-1).get('filter'), 'done=true')
		assert.equal(reads.at(-1).get('q'), 'Test')
		assert.equal(new URL(p.url()).searchParams.get('s'), 'Test')
		await clear()
		await visible(missing)
		await show()
		await expression.fill('done = true')
		await submit()
		await visible(done, [due, missing])
		await visible(other)
		assert.equal(new URL(p.url()).searchParams.get('filter'), 'done = true')
		await p.reload()
		await visible(done, [due, missing])
		await visible(other)
		await show()
		await expect(expression).toHaveValue('done = true')
		await expression.fill('due_date < now')
		await submit()
		await visible(due, [missing, done, other])
		await show()
		const include = dialog.getByRole('checkbox', {
			name: zh ? '包含筛选字段为空的任务' : 'Include tasks with missing values',
		})
		await press(include)
		await expect(include).toBeChecked()
		await submit()
		await visible(missing)
		await visible(due)
		assert.equal(reads.at(-1).get('filter_include_nulls'), 'true')
		await p.reload()
		await visible(missing)
		await visible(due)
		assert.equal(reads.at(-1).get('filter_include_nulls'), 'true')
		await clear()
		await expect.poll(() => new URL(p.url()).searchParams.has('filter')).toBe(false)
		await p.goto(url(kind) + '?filter=priority%20>=%204')
		await visible(due, [missing, other, done])
		await p.goto(url(kind) + '?s=meeting')
		await visible(missing, [other, done])
		await visible(due)
		assert.ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
		await p.screenshot({ path: folder + '/' + width + '-' + kind + '.png' })
		await p.goto(url(kind) + '?filter=unknown_column%3D1')
		await expect(p.getByRole('alert').first()).toBeVisible()
		await clear()
		await visible(due)
		console.log(
			engine,
			width,
			kind,
			'shared legacy query, expression reload, null values, reset, invalid recovery OK',
		)
	}
	if (!probe && !zh) {
		for (let i = 0; i < 2; i++)
			await request(path + '/tasks/bulk', {
				tasks: Array.from({ length: 27 }, (_, j) => ({ title: 'Batch ' + (i * 27 + j + 1) })),
			})
		const tail = '?filter=done%3Dfalse&s=Batch'
		for (const kind of ['list', 'table', 'kanban']) {
			await p.goto(url(kind) + tail)
			if (kind === 'kanban') {
				const more = p.getByRole('button', { name: 'Load more', exact: true })
				await more.click()
				await expect.poll(() => reads.at(-1).get('page')).toBe('2')
				await expect(p.getByText('Loaded 50/54', { exact: true })).toBeVisible()
				await more.click()
				await expect(more).toHaveCount(0)
				assert.equal(reads.at(-1).get('page'), '3')
			} else {
				const previous = p.getByRole('button', { name: 'Previous page', exact: true })
				await expect(previous).toBeDisabled()
				await p.getByRole('button', { name: 'Next page', exact: true }).click()
				await expect.poll(() => reads.at(-1).get('page')).toBe('2')
				await expect(p.locator('[data-open]')).toHaveCount(4)
				await p.reload()
				await expect(p.locator('[data-open]')).toHaveCount(4)
				await expect(previous).toBeEnabled()
			}
			assert.equal(reads.at(-1).get('filter'), 'done=false')
			assert.equal(reads.at(-1).get('q'), 'Batch')
			await expect(row(missing)).toHaveCount(0)
			console.log(engine, width, kind, '54 results across pages OK')
		}
	}
	await ctx.close()
}
try {
	if (!probe) await run(await account(320, 'visitor'), 320)
	await run(writer, 1366)
	assert.deepEqual(errors, [])
} finally {
	await browser.close()
}
