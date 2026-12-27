import { expect } from '@playwright/test'
import assert from 'node:assert/strict'
import { browser, out, url, ENGINE, LAB_LOGIN, request } from './lab.mjs'
let state
const errors = []
async function verify(width, token) {
	const p = await browser.newPage({
		locale: 'zh-CN',
		hasTouch: width < 500,
		storageState: state,
		viewport: { width, height: width > 500 ? 900 : 740 },
	})
	p.setDefaultTimeout(15500)
	p.on('pageerror', (e) => errors.push([width, e.message]))
	const loaded = new Set()
	p.on('response', (r) => {
		const path = new URL(r.url()).pathname
		if (r.status() === 200) loaded.add(path)
		if (r.status() >= 400 && path !== '/api/v2/user/token/refresh') errors.push([width, path, r.status()])
	})
	const name = '海岸高架 · 巡检 ' + width + ' ' + ENGINE + ' ' + Date.now().toString().slice(-5)
	const capture = async (label) => {
		const wide = await p.evaluate(() =>
			Array.from(
				document.querySelectorAll('body,.filter-bay,.filter-paper,fieldset,.filter-grid,.filter-belt'),
			)
				.filter((x) => x.offsetWidth > 0)
				.map((x) => [x.className, x.scrollWidth - x.clientWidth]),
		)
		assert(!wide.some(([, n]) => n > 1), JSON.stringify(wide))
		await p.screenshot({ path: out + '/filters-' + width + '-' + label + '.png' })
	}
	const listed = async () => await request('/projects/9/tasks?per_page=50', null, token)
	const prior = (await listed()).items.map((t) => t.id).sort()
	const origin = (await request('/projects/9', null, token)).title
	const wait = () =>
		p.waitForResponse((r) => r.request().method() === 'GET' && new URL(r.url()).pathname === '/api/v2/tasks')
	try {
		await p.goto(url + '/filters')
		if (!state) {
			await p.locator('input[autocomplete=username]').fill('mapper')
			await p.locator('#password').fill(LAB_LOGIN)
			await p.locator('button[type=submit]').click()
		}
		await p.getByRole('button', { name: '新建筛选' }).click()
		await p.locator('input[name=name]').fill(name)
		for (const preset of ['分给我的', '今天截止', '已逾期', '优先处理', '最近完成', '待办']) {
			const resp = wait()
			await p.locator('.filter-line').getByRole('button', { name: preset, exact: true }).click()
			assert.equal((await resp).status(), 200)
		}
		await p.getByLabel('限定项目').selectOption('9')
		const resp = wait()
		await p.getByRole('button', { name: '加入条件' }).click()
		const found = await (await resp).json()
		assert(found.total > 0)
		await expect(p.locator('.filter-sample').first()).toBeVisible()
		await p.getByLabel('收藏此筛选').check()
		await capture('preview')
		const made = p.waitForResponse((r) => r.request().method() === 'POST' && r.url().endsWith('/filters'))
		await p.locator('.filter-bay button[type=submit]').click()
		const result = await made
		assert.equal(result.status(), 201)
		const record = await result.json()
		const path = '/projects/' + (-record.id - 1)
		const item = await request(path, null, token)
		assert.equal(item.views.length, 4)
		const select = p.locator('select[aria-label="项目视图"]')
		await expect(select).toBeVisible({ timeout: 15000 })
		assert.equal(await select.locator('option').count(), 4)
		for (const i of [1, 2, 3, 0]) {
			const v = item.views[i]
			const endpoint = path + '/views/' + v.id + (i === 3 ? '/buckets/tasks' : '/tasks')
			if ((await select.inputValue()) === String(v.id)) continue
			await select.selectOption(String(v.id))
			await expect(select).toHaveValue(String(v.id))
			// A previously visited view may be served by its query cache.
			await expect.poll(() => loaded.has('/api/v2' + endpoint), { timeout: 12000 }).toBe(true)
			await expect(p.locator(i === 3 ? '[data-lane]' : '[data-open]').first()).toBeVisible()
			if (v.view_kind === 'table') {
				await p.getByRole('button', { name: '显示列', exact: true }).click()
				const dialog = p.locator('dialog[open]').last()
				await dialog.getByLabel('项目', { exact: true }).check()
				await dialog.getByRole('button', { name: '关闭', exact: true }).click()
				await expect(p.locator('table tbody')).toContainText(origin)
				await expect(p.locator('table tbody')).not.toContainText(name)
			} else if (v.view_kind === 'list') await expect(p.locator('.list .origin').first()).toHaveText(origin)
			await capture(v.view_kind)
		}
		await p.getByRole('button', { name: '编辑条件' }).click()
		await expect(p.locator('input[name=name]')).toHaveValue(name)
		await p.locator('input[name=name]').fill(name + ' v2')
		await p.locator('.filter-bay button[type=submit]').click()
		await expect(select).toBeVisible()
		await p.locator('.filter-belt button').first().click()
		await p.locator('.filter-find input').fill(name)
		await expect(p.locator('.filter-title')).toHaveText(name + ' v2')
		await p.locator('article button').last().click()
		await expect(p.locator('h2')).toHaveText(name + ' v2')
		await p.locator('button.danger').click()
		await expect(p.locator('.filter-find')).toBeVisible()
		await expect(p.locator('article').filter({ hasText: name })).toHaveCount(0)
		assert.deepEqual((await listed()).items.map((t) => t.id).sort(), prior)
		state = await p.context().storageState()
		console.log(ENGINE, width, 'six presets, live preview, four views, rename, delete, source intact OK')
	} catch (e) {
		await p.screenshot({ path: out + '/filters-' + width + '-error.png' })
		console.log(
			errors,
			[...loaded].filter((path) => path.includes('/views/')),
		)
		throw e
	} finally {
		await p.close()
	}
}
try {
	const { token } = await request('/login', { username: 'mapper', password: LAB_LOGIN })
	for (const width of [1440, 390, 320]) await verify(width, token)
	assert.deepEqual(errors, [])
} finally {
	await browser.close()
}
