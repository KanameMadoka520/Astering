import { base, api, account, browser, project, errors, folder, engine, probe } from './ui-parity-context.mjs'
import { expect } from '@playwright/test'
import assert from 'node:assert/strict'

async function run(width) {
	const zh = width === 320
	const actor = await account(width, 'mapper', 850)
	const { p } = actor
	const press = (node) => (zh ? node.tap() : node.click())
	const request = async (path, data) => {
		const res = await actor.ctx.request.fetch(api + path, {
			headers: actor.headers,
			method: data ? 'POST' : 'GET',
			data,
		})
		assert.ok(res.ok(), path + ' ' + res.status())
		return res.json()
	}
	const source = await request('/projects/' + project)
	const dest = await request('/projects', { title: 'West cabin ' + width, identifier: 'WEST' + width })
	const sourceList = source.views.find((entry) => entry.view_kind === 'list')
	const href = base + '/projects/' + source.id + '/' + sourceList.id
	const dialog = p.getByRole('dialog', { name: zh ? '新建任务' : 'New task' })
	const title = dialog.getByLabel(zh ? '任务标题' : 'Task title', { exact: false })
	const review = p.locator('dialog.drive-ui[open]')
	const confirm = review.getByRole('button', { name: zh ? /确认添加/ : /^Create/ })
	const reads = (suffix) => request('/projects/' + suffix + '/tasks?per_page=50')
	const attempts = []
	let reject = true
	let loseReceipt = false
	let holdRetry = false
	let releaseRetry
	const retryGate = new Promise((resolve) => (releaseRetry = resolve))
	await p.route(/\/api\/v2\/projects\/\d+\/tasks\/bulk$/, async (route) => {
		const req = route.request()
		if (req.method() !== 'POST') return route.continue()
		const pid = Number(new URL(req.url()).pathname.split('/').at(-3))
		attempts.push(pid)
		if (pid === dest.id && reject) return route.fulfill({ status: 409, json: { status: 409 } })
		if (pid === dest.id && holdRetry) await retryGate
		if (pid === dest.id && loseReceipt) {
			const stored = await route.fetch()
			assert.ok(stored.ok())
			return route.abort('failed')
		}
		return route.continue()
	})
	const localTitle = 'Signal parent ' + width
	const childTitle = 'Same child ' + width
	const sourceText = localTitle + '\n  ' + childTitle + ' +' + dest.identifier + '\n' +
		localTitle + '\n  ' + childTitle + ' +' + dest.identifier
	await p.goto(href)
	await press(p.getByRole('button', { name: zh ? '新建任务' : 'New task', exact: true }).first())
	await title.fill(sourceText)
	await title.press('Enter')
	await expect(review).toBeVisible()
	await expect(review.getByText(dest.title, { exact: true }).first()).toBeVisible()
	await expect(review.getByText(zh ? '上级任务 · 1' : 'Parent task · 1')).toBeVisible()
	await expect(review.getByText(zh ? '上级任务 · 3' : 'Parent task · 3')).toBeVisible()
	await expect(confirm).toBeDisabled()
	await review.getByRole('checkbox').check()
	await press(confirm)
	const retry = review.getByRole('button', { name: zh ? '重试未完成项' : 'Retry unfinished entries' })
	await expect(retry).toBeVisible()
	await expect(review.getByRole('status')).toContainText(zh ? '2 项已创建' : '2 created')
	assert.deepEqual(attempts, [source.id, dest.id])
	const parents = (await reads(source.id)).items.filter((task) => task.title === localTitle)
	assert.equal(parents.length, 2)
	assert.equal((await reads(dest.id)).items.length, 0)
	await p.screenshot({ path: folder + '/batch-pending-' + width + '.png' })
	await press(retry)
	await expect.poll(() => attempts.length).toBe(3)
	await expect(retry).toHaveAttribute('aria-disabled', 'false')
	reject = false
	holdRetry = true
	try {
		await retry.press('Enter')
		await expect.poll(() => attempts.length).toBe(4)
		await expect(retry).toHaveAttribute('aria-disabled', 'true')
		await retry.press('Enter')
		await p.keyboard.press('Escape')
		await expect(review).toBeVisible()
		assert.deepEqual(attempts, [source.id, dest.id, dest.id, dest.id])
	} finally {
		holdRetry = false
		releaseRetry()
	}
	await expect(review.getByRole('heading', { name: zh ? '任务已创建' : 'Tasks created', exact: true })).toBeVisible()
	assert.deepEqual(attempts, [source.id, dest.id, dest.id, dest.id])
	const unchanged = (await reads(source.id)).items.filter((task) => task.title === localTitle)
	assert.deepEqual(unchanged.map((task) => task.id), parents.map((task) => task.id))
	const children = (await reads(dest.id)).items.filter((task) => task.title === childTitle)
	assert.equal(children.length, 2)
	const byIndex = (a, b) => a.index - b.index
	children.sort(byIndex)
	parents.sort(byIndex)
	for (const [i, child] of children.entries()) {
		const stored = await request('/tasks/' + child.id)
		assert.deepEqual(stored.related_tasks.parenttask.map((parent) => parent.id), [parents[i].id])
	}
	await p.screenshot({ path: folder + '/batch-recovered-' + width + '.png' })
	await press(review.getByRole('button', { name: zh ? '关闭' : 'Close', exact: true }).last())
	await p.reload()
	for (const [i, parent] of parents.entries()) {
		const childRow = p.locator('[data-row="' + children[i].id + '"]')
		await expect(childRow).toBeVisible()
		assert.equal(await childRow.evaluate((node) => node.style.getPropertyValue('--depth')), '1')
		await expect(childRow.locator('button.source')).toContainText(dest.title)
		await press(p.locator('[data-open="' + parent.id + '"]'))
		await expect(p.locator('.links').getByRole('button', { name: childTitle, exact: false }).first()).toBeVisible()
		const stored = await request('/tasks/' + parent.id)
		assert.deepEqual(stored.related_tasks.subtask.map((child) => child.id), [children[i].id])
		await press(p.getByRole('dialog', { name: zh ? '任务详情' : 'Task details' })
			.getByRole('button', { name: zh ? '关闭' : 'Close', exact: true }).first())
	}
	const create = p.getByRole('button', { name: zh ? '新建任务' : 'New task', exact: true }).first()
	await press(create)
	const plain = ['First plain ' + width, 'Second plain ' + width, 'Third plain ' + width]
	await title.fill(plain[0])
	await title.press('End')
	await title.press('Shift+Enter')
	await expect(title).toHaveValue(plain[0] + '\n')
	await title.fill(plain.join('\n'))
	await title.press('Enter')
	await press(confirm)
	await expect(review).toHaveCount(0)
	await p.reload()
	await expect(p.locator('[data-open]').filter({ hasText: new RegExp('plain ' + width + '$') })).toHaveText(plain)

	await press(create)
	loseReceipt = true
	await title.fill('Known one ' + width + '\nKnown two ' + width +
		'\nRemote one ' + width + ' +' + dest.identifier + '\nRemote two ' + width + ' +' + dest.identifier)
	await title.press('Enter')
	await review.getByRole('checkbox').check()
	await press(confirm)
	await expect(review.getByRole('alert')).toContainText(
		zh ? '未收到可靠的创建回执' : 'Unconfirmed creation',
	)
	await expect(retry).toHaveCount(0)
	assert.deepEqual(attempts.slice(-2), [source.id, dest.id])
	assert.equal((await reads(dest.id)).items.filter((task) => /^Remote (one|two)/.test(task.title)).length, 2)
	await p.screenshot({ path: folder + '/batch-unconfirmed-' + width + '.png' })
	await actor.ctx.close()
	console.log('PASS', engine, width, 'cross-project recovery, nested list, source order, and no retry after a lost receipt')
}

async function unknownBatch(width) {
	const zh = width === 320
	const { ctx, p, headers } = await account(width, 'mapper', 850)
	const call = async (path) => {
		const result = await ctx.request.get(api + path, { headers })
		assert.equal(result.status(), 200)
		return result.json()
	}
	const source = await call('/projects/' + project)
	const list = source.views.find(({ view_kind }) => view_kind === 'list')
	const endpoint = '/projects/' + project + '/tasks'
	const writes = []
	let fault = 'lost'
	await p.route('**/api/v2' + endpoint + '/bulk', async (route) => {
		const request = route.request()
		if (request.method() !== 'POST') return route.continue()
		writes.push(request.postDataJSON().tasks.map(({ title }) => title))
		if (fault === 'unavailable') return route.fulfill({ status: 500, json: { message: 'Temporary write error' } })
		if (fault === 'lost' && writes.length === 1) {
			const stored = await route.fetch()
			assert.equal(stored.status(), 201)
			return route.abort('failed')
		}
		return route.continue()
	})
	const newTask = zh ? '新建任务' : 'New task'
	const open = p.getByRole('button', { name: newTask, exact: true }).first()
	const input = p.getByRole('dialog', { name: newTask }).getByLabel(zh ? '任务标题' : 'Task title', { exact: false })
	const review = p.getByRole('dialog', { name: zh ? '核对快速添加' : 'Review quick entry', exact: true })
	const create = review.getByRole('button', { name: zh ? /^确认添加/ : /^Create/ })
	const confirmation = p.getByRole('dialog', { name: zh ? '结束本次恢复' : 'End this recovery', exact: true })
	const names = [`One receipt ${width}`, `Two receipts ${width}`]
	const original = names[0] + '\n  ' + names[1]
	const stored = async (titles) => (await call(endpoint + '?per_page=50')).items.filter(({ title }) => titles.includes(title))
	await p.goto(base + `/projects/${project}/${list.id}`)
	await open.click()
	await input.fill(original)
	await input.press('Enter')
	await create.click()
	await expect(review.getByRole('alert')).toContainText(zh ? '未收到可靠的创建回执' : 'Unconfirmed creation')
	assert.deepEqual(writes, [names])
	const first = await stored(names)
	assert.equal(first.length, 2)
	if (probe) {
		await review.getByRole('button', { name: zh ? '返回编辑' : 'Edit text', exact: true }).click()
		await expect(input).toHaveValue(original)
		await p.screenshot({ path: folder + '/batch-blindly-reopened-' + width + '.png' })
		await input.press('Enter')
		await create.click()
		await expect.poll(async () => (await stored(names)).length).toBe(4)
		assert.deepEqual(writes, [names, names])
		console.log(width, 'old candidate let the unknown batch create the same tasks a second time')
		await ctx.close()
		return
	}
	await p.keyboard.press('Escape')
	await expect(confirmation).toBeVisible()
	await expect(confirmation.getByRole('textbox')).toHaveValue(original)
	if (engine === 'chromium') {
		await ctx.grantPermissions(['clipboard-read', 'clipboard-write'])
		await confirmation.getByRole('button', { name: zh ? '复制原文' : 'Copy original input', exact: true }).click()
		await expect(confirmation.getByRole('status')).toContainText(zh ? '已复制原文' : 'Original input copied')
		assert.equal(await p.evaluate(() => navigator.clipboard.readText()), original)
	}
	await p.screenshot({ path: folder + '/batch-unknown-confirmation-' + width + '.png' })
	await confirmation.getByRole('button', { name: zh ? '继续核对' : 'Keep reviewing', exact: true }).click()
	await expect(review.getByRole('alert')).toBeVisible()
	assert.deepEqual(writes, [names])
	await review.getByRole('button', { name: zh ? '结束恢复' : 'End recovery', exact: true }).click()
	await confirmation.getByRole('button', { name: zh ? '确认结束' : 'Confirm end', exact: true }).click()
	await expect(confirmation).toHaveCount(0)
	await expect(review).toHaveCount(0)
	await open.click()
	await expect(input).toHaveValue('')
	await input.press('Enter')
	assert.deepEqual(writes, [names])
	assert.deepEqual((await stored(names)).map(({ id }) => id), first.map(({ id }) => id))

	fault = 'unavailable'
	const newNames = [`New independent draft ${width}`, `Still unsubmitted ${width}`]
	await input.fill(newNames.join('\n'))
	await input.press('Enter')
	await create.click()
	await expect(review.getByRole('alert')).toContainText(zh ? '未收到可靠的创建回执' : 'Unconfirmed creation')
	assert.deepEqual(writes, [names, newNames])
	assert.deepEqual(await stored(newNames), [])
	await expect(create).toHaveCount(0)
	await expect(review.getByText(zh ? '未确认' : 'Unconfirmed', { exact: true })).toHaveCount(2)
	await ctx.close()
	console.log(width, 'confirmed 201 lost in transit, copied original input, kept recovery open, no duplicate; ambiguous 500 held separately')
}

async function unknownEntry(entry) {
	const { ctx, p, headers } = await account(390, 'mapper', 850)
	async function request(path, data) {
		const result = await ctx.request.fetch(api + path, { method: data ? 'POST' : 'GET', headers, data })
		assert.equal(result.status(), data ? 201 : 200)
		return result.json()
	}
	const source = await request('/projects', { title: 'Recovery entry ' + entry })
	const endpoint = '/projects/' + source.id + '/tasks'
	const path = base + '/projects/' + source.id + '/'
	const list = source.views.find(({ view_kind }) => view_kind === 'list')
	const title = 'Unconfirmed task in ' + entry
	const titles = entry === 'board' ? [title, 'Nested task in ' + entry] : [title]
	const original = titles.join('\n  ')
	let input
	let reopen = async () => {}
	let writeCount = 0
	let stored = []
	await p.route('**/api/v2' + endpoint + (entry === 'board' ? '/bulk' : ''), async (route) => {
		const req = route.request()
		if (req.method() !== 'POST') return route.continue()
		const data = req.postDataJSON()
		assert.deepEqual((data.tasks ?? [data]).map(({ title }) => title), titles)
		writeCount++
		const response = await route.fetch()
		assert.equal(response.status(), 201)
		const body = await response.json()
		stored = body.tasks ?? [body]
		await route.abort('failed')
	})
	if (entry === 'board') {
		const board = source.views.find(({ view_kind }) => view_kind === 'kanban')
		await p.goto(path + board.id)
		await p.locator('[data-add]').filter({ visible: true }).first().tap()
		input = p.locator('.composer textarea').filter({ visible: true })
	} else if (entry === 'search') {
		await p.goto(path + list.id)
		reopen = async () => {
			await p.getByRole('button', { name: 'Open navigation', exact: true }).tap()
			await p.locator('[data-global-search]').filter({ visible: true }).tap()
			await p.getByRole('option', { name: /^New task/ }).tap()
		}
		await reopen()
		const editor = p.getByRole('dialog', { name: 'New task' })
		await editor.getByLabel('Destination project').selectOption(String(source.id))
		input = editor.locator('textarea')
	} else {
		const parent = await request(endpoint, { title: 'Relationship recovery anchor' })
		await p.goto(base + '/tasks/' + parent.id)
		const details = p.getByRole('dialog', { name: 'Task details', exact: true })
		await details.getByRole('button', { name: 'Add link', exact: true }).tap()
		await details.getByRole('combobox', { name: 'Relationship', exact: true }).selectOption('subtask')
		input = details.getByRole('searchbox', { name: 'Search tasks to link', exact: true })
	}
	await input.fill(original)
	await input.press(entry === 'link' ? 'Enter' : 'Control+Enter')
	const review = p.getByRole('dialog', { name: 'Review quick entry', exact: true })
	await review.getByRole('button', { name: /^Create/ }).tap()
	await expect(review.getByRole('alert')).toContainText('Unconfirmed creation')
	const popupEvent = p.waitForEvent('popup')
	await review.getByRole('link', { name: /Check project in a new tab/ }).tap()
	const popup = await popupEvent
	await expect(popup).toHaveURL(new RegExp(`/projects/${source.id}(?:/\\d+)?$`))
	await popup.close()
	await expect(review).toBeVisible()
	await review.getByRole('button', { name: 'End recovery', exact: true }).tap()
	const confirm = p.getByRole('dialog', { name: 'End this recovery', exact: true })
	await expect(confirm.getByRole('textbox')).toHaveValue(original)
	await confirm.getByRole('button', { name: 'Confirm end', exact: true }).tap()
	await expect(review).toHaveCount(0)
	await reopen()
	await expect(input).toHaveValue('')
	const next = 'Separate new input in ' + entry
	await input.fill(next)
	await expect(input).toHaveValue(next)
	const { items } = await request(endpoint)
	assert.deepEqual(items.filter((item) => titles.includes(item.title)).map(({ id }) => id).sort(), stored.map(({ id }) => id).sort())
	assert.equal(writeCount, 1)
	assert(!items.some(({ title }) => title === next))
	if (entry === 'link') assert(!(await request('/tasks/' + stored[0].id)).related_tasks?.parenttask?.length)
	await p.screenshot({ path: folder + '/batch-after-close-' + entry + '.png' })
	await ctx.close()
	console.log('390', entry, 'checked project without repeating the write, explicitly ended recovery, retained new input')
}

try {
	for (const width of [1366, 320]) {
		if (!probe) await run(width)
		await unknownBatch(width)
	}
	if (!probe) for (const entry of ['board', 'search', 'link']) await unknownEntry(entry)
	assert.deepEqual(errors, [])
} finally {
	await browser.close()
}
