import assert from 'node:assert/strict'
import { expect } from '@playwright/test'
import { browser, out, url, ENGINE, LAB_LOGIN, request } from './lab.mjs'
let state
const errors = []
async function run(width, token, project, dest) {
	const view = project.views.find((v) => v.view_kind === 'kanban')
	const p = await browser.newPage({
		locale: 'zh-CN',
		hasTouch: width < 500,
		storageState: state,
		viewport: { width, height: width > 500 ? 900 : 740 },
	})
	p.setDefaultTimeout(10000)
	p.on('pageerror', (e) => errors.push(e.message))
	const responses = []
	p.on('response', (r) => {
		const path = new URL(r.url()).pathname
		if (path.endsWith('/tasks/bulk') || (r.request().method() === 'PATCH' && path.includes('/tasks/')))
			responses.push(r.status())
		else if (r.status() >= 400 && path !== '/api/v2/user/token/refresh')
			errors.push([width, path, r.status()])
	})
	const detail = p.locator('dialog.detail')
	const modal = p.locator('dialog.drive-ui[open]').last()
	const control = (name) => detail.getByRole('button', { name, exact: true })
	const button = (name) => modal.getByRole('button', { name, exact: true })
	const col = p.locator('[data-lane]').first()
	try {
		await p.goto(url + '/projects/' + project.id + '/' + view.id)
		if (!state) {
			await p.locator('input[autocomplete=username]').fill('mapper')
			await p.locator('#password').fill(LAB_LOGIN)
			await p.locator('button[type=submit]').click()
		}
		await col.locator('[data-add]').click()
		const input = col.locator('.composer textarea')
		const add = col.locator('.composer .ba-solid')
		await input.fill('重复条目\n'.repeat(101))
		await expect(add).toBeDisabled()
		await expect(col.locator('.ba-issue')).toContainText('最多添加 100')
		const lines = ['验证目标权限', '核对图片与说明', '整理观测记录']
		await input.fill(lines.join('\n\n'))
		await input.press('End')
		await input.press('Enter')
		await expect(add).toContainText('3')
		assert.deepEqual(responses, [])
		await p.screenshot({ path: out + '/batch-' + width + '.png' })
		const posted = p.waitForResponse(
			(r) => r.request().method() === 'POST' && r.url().endsWith('/tasks/bulk'),
		)
		await add.click()
		const { tasks } = await (await posted).json()
		assert.deepEqual(
			tasks.map((t) => t.title),
			lines,
		)
		await expect(input).toHaveValue('')
		await input.press('Escape')
		const id = tasks[0].id
		const card = p.locator('[data-card="' + id + '"]').first()
		await card.locator('[data-open]').click()
		await control('复制任务').click()
		await expect(modal).toContainText('打卡记录')
		const clone = p.waitForResponse((r) => r.request().method() === 'POST' && r.url().endsWith('/duplicate'))
		await button('确认复制').click()
		const duplicated = await (await clone).json()
		const copyId = duplicated.duplicated_task.id
		assert.notEqual(copyId, id)
		await expect(p).toHaveURL(new RegExp('task=' + copyId))
		await expect(detail.locator('h3').first()).toContainText(lines[0])
		await p.goto(url + '/tasks/' + id)
		await control('移到其他项目').click()
		await expect(button('确认移动')).toBeDisabled()
		async function choose() {
			await modal.locator('input[type=search]').fill('LINE')
			await modal.getByText(dest.title, { exact: true }).first().click()
			await expect(button('确认移动')).toBeEnabled()
		}
		await choose()
		await button('取消').click()
		assert.deepEqual(responses, [201])
		await control('移到其他项目').click()
		await choose()
		const path = '/tasks/' + id
		const update = await fetch(url + '/api/v2' + path, {
			method: 'PATCH',
			headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json-patch+json' },
			body: JSON.stringify([{ op: 'replace', path: '/title', value: '修订后的记录' }]),
		})
		assert.equal(update.status, 200)
		await button('确认移动').click()
		await expect(detail.locator('.remove')).toContainText('已取消移动')
		await expect(detail.locator('h3').first()).toContainText('修订后的记录')
		await control('移到其他项目').click()
		await choose()
		assert.ok(await modal.evaluate((e) => e.scrollWidth <= e.clientWidth + 1))
		await p.screenshot({ path: out + '/move-' + width + '.png' })
		await button('确认移动').click()
		await expect(detail).toHaveCount(0)
		await expect(card).toHaveCount(0)
		assert.deepEqual(responses, [201, 409, 200])
		const after = await request(path, null, token)
		assert.equal(after.project_id, dest.id)
		assert.equal(after.title, '修订后的记录')
		console.log(
			ENGINE,
			width,
			'batch limits, ordering, cancel, stale revision, transfer, old board refresh passed',
		)
		// Full-page navigation rotates the HttpOnly refresh cookie. Capture it only after the final navigation.
		state = await p.context().storageState()
	} catch (e) {
		await p.screenshot({ path: out + '/move-' + width + '-error.png' })
		console.log(errors, responses)
		throw e
	} finally {
		await p.close()
	}
}
try {
	const { token } = await request('/login', { username: 'mapper', password: LAB_LOGIN })
	const { items } = await request('/projects?per_page=50', null, token)
	const sea = items.find((p) => p.identifier === 'SEA')
	const dest = items.find((p) => p.identifier === 'LINE')
	for (const width of [1440, 390, 320]) await run(width, token, sea, dest)
	assert.deepEqual(errors, [])
} finally {
	await browser.close()
}
