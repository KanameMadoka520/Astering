import { base, api, account, browser, project, errors, folder, engine } from './ui-parity-context.mjs'
import { expect } from '@playwright/test'
import assert from 'node:assert/strict'
async function run(width) {
	const zh = width === 320,
		mobile = width < 500
	const { ctx, p, headers } = await account(width, 'mapper')
	p.on('response', (response) => {
		if (response.status() >= 400) console.log('status', new URL(response.url()).pathname, response.status())
	})
	p.on('requestfailed', (request) => {
		if (!request.failure()?.errorText.includes('ABORT'))
			console.log('failed', request.resourceType(), request.failure()?.errorText)
	})
	const diagnose = async (e) => {
		console.log('failed interaction', new URL(p.url()).pathname, errors)
		await p.screenshot({ path: folder + '/failed-' + width + '.png' })
		throw e
	}
	const reader = await account(width, 'visitor')
	const press = (l) => (mobile ? l.tap() : l.click())
	const get = async (path, data) => {
		const r = await ctx.request.fetch(api + path, { headers, method: data ? 'POST' : 'GET', data })
		assert.ok(r.ok(), path + ' ' + r.status())
		return r.json()
	}
	const child = await get('/projects', { title: 'Flight cabin ' + width, parent_project_id: project })
	const endpoint = '/projects/' + child.id,
		link = base + endpoint + '/settings/edit'
	const peerAccess = async () =>
		(await reader.ctx.request.get(api + endpoint, { headers: reader.headers })).status()
	assert.equal(await peerAccess(), 200)
	await p.goto(link)
	const parent = p.getByRole('combobox', { name: zh ? '上级项目' : 'Parent project' })
	await expect(parent).toHaveValue(String(project), { timeout: 15000 })
	await parent.selectOption('0')
	await parent.press('Tab')
	await expect(parent).toHaveValue('0')
	let release
	const hold = new Promise((resolve) => (release = resolve))
	await p.route(api + endpoint, async (r) => {
		if (r.request().method() === 'PATCH') {
			assert.deepEqual(
				r
					.request()
					.postDataJSON()
					.filter((op) => op.op !== 'test')
					.map((op) => op.path),
				['/parent_project_id'],
			)
			await hold
		}
		await r.continue()
	})
	const btn = (en, cn) => p.getByRole('button', { name: zh ? cn : en, exact: true })
	await press(btn('Save', '保存'))
	await press(btn('Confirm', '确认'))
	await expect(btn('Saving…', '保存中…')).toBeDisabled()
	assert.equal((await get(endpoint)).parent_project_id, project)
	release()
	await expect.poll(async () => (await get(endpoint)).parent_project_id).toBe(0)
	await expect.poll(() => p.url() !== link).toBe(true)
	assert.ok([403, 404].includes(await peerAccess()))
	await p.goto(link)
	await expect(parent).toHaveValue('0', { timeout: 15000 }).catch(diagnose)
	await p.reload()
	await expect(parent).toHaveValue('0', { timeout: 15000 }).catch(diagnose)
	console.log(
		engine,
		width,
		'parent cleared, delayed save, inherited viewer lost access, reopen and reload OK',
	)

	const task = await get('/projects/' + project + '/tasks', {
		title: 'Mission progress ' + width,
		description: '<p>Keep this description</p>',
		priority: 3,
		percent_done: 0.5,
	})
	const path = '/tasks/' + task.id,
		url = base + path
	const before = await get(path)
	assert.equal(before.percent_done, 0.5)
	const views = (await get('/projects/' + project)).views
	const open = (kind) =>
		p.goto(base + '/projects/' + project + '/' + views.find((v) => v.view_kind === kind).id)
	const row = p.locator('[data-open="' + task.id + '"]').first()
	await open('list')
	await expect(row).toBeVisible({ timeout: 15000 })
	await expect(p.locator('progress[value="0.5"]')).toBeVisible()
	await press(row)
	const edit = btn('Edit task', '编辑任务')
	await press(edit)
	const modal = p.getByRole('dialog', { name: zh ? '编辑任务' : 'Edit task', exact: true })
	const progress = modal.getByRole('spinbutton', { name: zh ? '进度（%）' : 'Progress (%)' })
	const save = modal.getByRole('button', { name: zh ? '保存' : 'Save', exact: true })
	await expect(progress).toHaveValue('50')
	await press(modal.locator('.progress').getByRole('button', { name: zh ? '清除' : 'Clear' }))
	let fault = true
	const writes = []
	await p.route(api + path, async (r) => {
		if (r.request().method() === 'PATCH') {
			writes.push(r.request().postDataJSON())
			if (fault) {
				fault = false
				return r.abort('failed')
			}
		}
		await r.continue()
	})
	await press(save)
	await expect(modal.getByRole('alert')).toBeVisible()
	await expect(save).toBeEnabled()
	await expect(progress).toHaveValue('0')
	assert.equal((await get(path)).percent_done, 0.5)
	await press(save)
	await expect(modal).toHaveCount(0)
	const after = await get(path)
	assert.equal(after.percent_done, 0)
	for (const field of [
		'title',
		'description',
		'priority',
		'done',
		'due_date',
		'start_date',
		'end_date',
		'project_id',
	])
		assert.deepEqual(after[field], before[field])
	for (const kind of ['list', 'kanban']) {
		await open(kind)
		await expect(row).toBeVisible({ timeout: 15000 })
		const owner =
			kind === 'list'
				? p.locator('li[data-row="' + task.id + '"]')
				: p.locator('article[data-card="' + task.id + '"]')
		await expect(owner).toBeVisible()
		await expect(owner.locator('progress,meter')).toHaveCount(0)
	}
	await p.goto(url)
	await press(edit)
	await progress.fill('70')
	await press(save)
	await expect(modal).toHaveCount(0)
	await p.reload()
	await press(edit).catch(diagnose)
	await expect(progress).toHaveValue('70')
	await p.screenshot({ path: folder + '/progress-' + width + '.png' })
	await reader.p.goto(url)
	await expect(reader.p.locator('dialog.detail dd').filter({ hasText: '70%' })).toBeVisible({
		timeout: 15000,
	})
	await expect(
		reader.p.getByRole('button', { name: zh ? '编辑任务' : 'Edit task', exact: true }),
	).toHaveCount(0)
	await progress.fill('0')
	await press(save)
	await expect(modal).toHaveCount(0)
	assert.equal((await get(path)).percent_done, 0)
	assert.equal(writes.length, 4)
	assert.deepEqual(
		writes.map((ops) => ops.filter((op) => op.op !== 'test').map(({ path, value }) => [path, value])),
		[0, 0, 0.7, 0].map((value) => [['/percent_done', value]]),
	)
	assert.ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
	await reader.p.goto(url)
	await expect(reader.p.getByText(task.title, { exact: true }).first()).toBeVisible({ timeout: 15000 })
	await expect(
		reader.p.getByRole('button', { name: zh ? '编辑任务' : 'Edit task', exact: true }),
	).toHaveCount(0)
	console.log(
		engine,
		width,
		'progress failure, preserved fields, retry, clear, save, reload, viewer read only OK',
	)
	const list = await get('/projects/' + project + '/tasks', {
		title: 'Flight tasks ' + width,
		description:
			'<ul data-type="taskList"><li data-checked="true" data-type="taskItem"><label><input type="checkbox" checked><span></span></label><div><p>Parent item</p><ul data-type="taskList"><li data-checked="false" data-type="taskItem"><label><input type="checkbox"><span></span></label><div><p>Child item</p></div></li></ul></div></li></ul>',
	})
	await reader.p.goto(base + '/tasks/' + list.id)
	const parentLine = reader.p.locator('.task-body p').filter({ hasText: 'Parent item' })
	const childLine = reader.p.locator('.task-body p').filter({ hasText: 'Child item' })
	await expect(parentLine).toHaveCSS('text-decoration-line', 'line-through')
	await expect(childLine).toHaveCSS('text-decoration-line', 'none')
	const color = (el) => el.evaluate((n) => getComputedStyle(n).color)
	assert.notEqual(await color(parentLine), await color(childLine))
	assert.deepEqual(
		await childLine.evaluate((node) => {
			const struck = []
			for (let current = node; current; current = current.parentElement)
				if (getComputedStyle(current).textDecorationLine.includes('line-through'))
					struck.push(current.tagName)
			return struck
		}),
		[],
	)
	console.log(engine, width, 'nested unchecked child and all ancestors have no line-through')
	await reader.ctx.close()
	await ctx.close()
}
try {
	await run(1366)
	await run(390)
	await run(320)
	assert.deepEqual(errors, [])
} finally {
	await browser.close()
}
