import { base, api, account, browser, project, errors, folder, engine } from './ui-parity-context.mjs'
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
	await p.route(/\/api\/v2\/projects\/\d+\/tasks\/bulk$/, async (route) => {
		const req = route.request()
		if (req.method() !== 'POST') return route.continue()
		const pid = Number(new URL(req.url()).pathname.split('/').at(-3))
		attempts.push(pid)
		if (pid === dest.id && reject) return route.fulfill({ status: 409, json: { status: 409 } })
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
	await retry.press('Enter')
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

try {
	for (const width of [1366, 320]) await run(width)
	assert.deepEqual(errors, [])
} finally {
	await browser.close()
}
