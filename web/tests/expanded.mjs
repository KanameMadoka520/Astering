import assert from 'node:assert/strict'
import { expect as baseExpect } from '@playwright/test'
import { browser, out, url, ENGINE, LAB_LOGIN, request } from './lab.mjs'
const expect = baseExpect.configure({ timeout: 10000 })
const errors = []
const { token } = await request('/login', { username: 'mapper', password: LAB_LOGIN })
const call = (path, data) => request(path, data, token)
async function setup() {
	const project = await call('/projects', { title: '回声峡谷测绘 · 52 组行动' })
	const remote = await call('/projects', { title: '观测数据归档' })
	const path = '/projects/' + project.id
	const add = async (tasks) => (await call(path + '/tasks/bulk', { tasks })).tasks
	const roots = await add(
		Array.from({ length: 52 }, (_, i) => ({
			title: '校准轮次 ' + String(i + 1).padStart(2, '0'),
			...(i === 0 ? { start_date: '2026-03-15T12:00:00Z', end_date: '2026-03-20T14:00:00Z' } : {}),
		})),
	)
	const children = Array.from({ length: 112 }, (_, i) => ({
		title: '观测点 ' + String(i + 1).padStart(3, '0') + ' · 核对温度序列与测量记录',
		done: i === 4,
	}))
	const list = [...(await add(children.slice(0, 100))), ...(await add(children.slice(100)))]
	const extra = await call('/projects/' + remote.id + '/tasks', { title: '移交外业归档 · 关联项目' })
	const view = (name) => project.views.find((v) => v.view_kind === name).id
	const relate = (a, b) =>
		call('/tasks/' + a.id + '/relations', { other_task_id: b.id, relation_kind: 'subtask' })
	await relate(roots[0], list[0])
	await relate(roots[1], list[0])
	await relate(roots.at(-1), list[0])
	await relate(list[0], extra)
	for (const child of list.slice(1)) await relate(roots[0], child)
	const rows = async (page) =>
		await call(
			path +
				'/views/' +
				view('list') +
				'/tasks?per_page=50&sort_by=index&order_by=asc&filter=done%20%3D%20false&expand=subtasks&page=' +
				page,
		)
	const a = await rows(1),
		b = await rows(2)
	assert.equal(a.total, 52)
	assert.equal(a.items.length, 163)
	assert.equal(b.total_pages, 2)
	assert.equal(b.items.length, 4)
	assert.ok([a, b].every((p) => p.items.some((row) => row.id === extra.id)))
	const shared = list[0].id
	const tail = a.items[49].id
	return { view, path, shared, external: extra.id, owned: remote.id, tail, first: roots[0].id }
}
let state
async function exercise({ view, path, shared, external, owned, tail, first }, width) {
	const page = await browser.newPage({
		locale: 'zh-CN',
		hasTouch: width < 500,
		storageState: state,
		viewport: { width, height: width > 500 ? 820 : 740 },
	})
	page.setDefaultTimeout(11000)
	page.on('pageerror', (e) => errors.push(e.name))
	page.on('request', (req) => {
		const target = new URL(req.url())
		if (target.origin !== url && !['blob:', 'data:'].includes(target.protocol)) errors.push('external')
		if (target.pathname.includes('/views/') && target.pathname.endsWith('/tasks') && req.method() === 'GET') {
			const expand = target.searchParams.getAll('expand')
			if (target.pathname.endsWith('/' + view('table') + '/tasks') && expand.includes('subtasks'))
				errors.push('expanded table')
		}
	})
	const screen = async (name) => {
		await page.screenshot({ path: out + '/expanded-' + width + '-' + name + '.png' })
		const diagnostics = await page.evaluate(() =>
			[document.documentElement, ...document.querySelectorAll('.views footer,.views .list')].map((e) => [
				e.tagName,
				e.scrollWidth - e.clientWidth,
			]),
		)
		assert.deepEqual(
			diagnostics.filter(([, overflow]) => overflow > 1),
			[],
		)
	}
	const open = (name, search = '') => page.goto(url + path + '/' + view(name) + search)
	const mode = page.getByRole('button', { name: '按上级分组', exact: true })
	const row = (id) => page.locator('[data-row="' + id + '"]')
	const root = page.locator('.root-count')
	const stable = async () => await page.locator('.body[inert]').waitFor({ state: 'detached' })
	try {
		await open('list', '?sort_by=index&order_by=asc')
		if (!state) {
			await page.locator('input[autocomplete=username]').fill('mapper')
			await page.locator('#password').fill(LAB_LOGIN)
			await page.locator('button[type=submit]').click()
		}
		await expect(mode).toHaveAttribute('aria-pressed', 'true')
		await expect(root).toHaveText(/根任务\s*52[\s\S]*163/)
		await expect(row(first)).toHaveAttribute('aria-setsize', '163')
		await expect(row(shared)).toHaveCount(1)
		await expect(row(shared)).toContainText(/上级\s*3/)
		await expect(row(external)).toBeVisible()
		await expect(row(external).locator('button.state')).toBeDisabled()
		assert.ok((await page.locator('[data-row]').count()) < 40)
		await screen('list')
		await page.keyboard.press('k')
		await expect(row(tail).locator('[data-open]')).toBeFocused()
		await screen('end')
		await page.keyboard.press('Enter')
		await page.locator('dialog[open]').first().waitFor()
		await page.keyboard.press('Escape')
		await expect(row(tail).locator('[data-open]')).toBeFocused()
		await page.keyboard.press('Home')
		await expect(row(first).locator('[data-open]')).toBeFocused()
		await row(first).locator('button[aria-expanded=true]').click()
		await expect(row(shared)).toHaveCount(0)
		await row(first).locator('button[aria-expanded=false]').click()
		await expect(row(shared)).toHaveCount(1)
		await page.getByRole('button', { name: '下一页', exact: true }).click()
		await expect(root).toHaveText(/根任务\s*52[\s\S]*\D4\s*·/)
		await expect(row(shared)).toHaveCount(1)
		await expect(row(shared)).toContainText(/上级\s*3/)
		await expect(row(external)).toBeVisible()
		await screen('page-2')
		await row(shared).locator('[data-open]').click()
		const detail = page.locator('dialog[open]').last()
		await expect(detail.locator('button.path')).toContainText('校准轮次 52')
		await detail.getByRole('button', { name: '下一项', exact: true }).click()
		await expect(detail.getByRole('button', { name: /前往所属项目中的任务/ })).toBeVisible()
		await page.keyboard.press('Escape')
		await expect(row(external).locator('[data-open]')).toBeFocused()
		await expect(row(external).locator('button.source')).toBeVisible()
		await mode.click()
		await expect(mode).toHaveAttribute('aria-pressed', 'false')
		await stable()
		await expect(page.locator('[data-row]')).toHaveCount(50)
		await expect(root).toHaveCount(0)
		await page.reload()
		await expect(mode).toHaveAttribute('aria-pressed', 'false')
		await expect(page.locator('[data-row]')).toHaveCount(50)
		await mode.click()
		await expect(root).toHaveText(/根任务\s*52[\s\S]*163/)
		await open('table')
		await expect(page.locator('table [data-row]')).toHaveCount(50)
		await expect(root).toHaveCount(0)
		await open('gantt', '?dateFrom=2026-03-01&dateTo=2026-03-31')
		await expect(root).toHaveText(/根任务\s*1[\s\S]*114/)
		await expect(row(shared)).toHaveCount(1)
		await expect(row(external)).toBeVisible()
		await expect(row(first).locator('.bar')).toBeInViewport()
		const offset = await page.locator('.chart').evaluate((node) => node.scrollLeft)
		await screen('gantt')
		await row(first).locator('[data-open]').focus()
		await page.keyboard.press('End')
		await expect(page.locator('[data-index="113"] [data-open]')).toBeFocused()
		await page.keyboard.press('Home')
		await expect(row(first).locator('[data-open]')).toBeFocused()
		await expect(row(first).locator('.bar')).toBeInViewport()
		assert.ok(Math.abs((await page.locator('.chart').evaluate((node) => node.scrollLeft)) - offset) < 2)
		await row(external).locator('[data-open]').click()
		const inProject = detail.getByRole('button', { name: /前往所属项目中的任务/ })
		await expect(inProject).toBeVisible()
		const rename = detail.getByRole('button', { name: '重命名', exact: true })
		await expect(rename).toHaveCount(0)
		await inProject.click()
		await page.waitForURL(
			(target) =>
				target.pathname.startsWith('/projects/' + owned + '/') &&
				target.searchParams.get('task') === String(external),
		)
		await expect(rename).toBeVisible()
		await page.keyboard.press('Escape')
		await expect(detail).toHaveCount(0)
		state = await page.context().storageState()
		console.log(
			'PASS',
			ENGINE,
			width,
			'52 roots · 3 parents · nested cross-project task · 163 visible · virtual keyboard and paging',
		)
	} catch (e) {
		await page.screenshot({ path: out + '/expanded-' + width + '-error.png' })
		console.log(errors)
		throw e
	} finally {
		await page.close()
	}
}
try {
	const sample = await setup()
	for (const width of [1366, 390, 320]) await exercise(sample, width)
	assert.deepEqual(errors, [])
} finally {
	await browser.close()
}
