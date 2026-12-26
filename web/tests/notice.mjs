import { chromium, webkit, firefox, expect } from '@playwright/test'
import { mkdirSync } from 'node:fs'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'

const { LAB_LOGIN, ASTERING_LAB_DIR, ENGINE = 'chromium' } = process.env
assert.ok(LAB_LOGIN && ASTERING_LAB_DIR && process.env.DATABASE_URL?.endsWith('/candidate'))
const url = 'http://127.0.0.1:13457'
const out = ASTERING_LAB_DIR + '/journey/' + ENGINE
mkdirSync(out, { recursive: true })
const browser = await { chromium, webkit, firefox }[ENGINE].launch({
	executablePath: process.env.BROWSER_PATH,
})
const errors = []
async function setup() {
	const result = await fetch(url + '/api/v2/login', {
		method: 'POST',
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify({ username: 'mapper', password: LAB_LOGIN }),
	})
	const headers = {
		'Content-Type': 'application/json',
		Authorization: 'Bearer ' + (await result.json()).token,
	}
	const sea = (await (await fetch(url + '/api/v2/projects?q=SEA', { headers })).json()).items.find(
		(p) => p.identifier === 'SEA',
	)
	const parent =
		sea ??
		(await (await fetch(url + '/api/v2/projects?per_page=50', { headers })).json()).items.find(
			(p) => p.identifier === 'SEA',
		)
	const res = await fetch(url + '/api/v2/projects', {
		method: 'POST',
		headers,
		body: JSON.stringify({ title: '星原考察 ' + randomUUID().slice(-5), parent_project_id: parent.id }),
	})
	assert.ok(res.ok)
	return (await res.json()).id
}
const btn = (page, name) => page.getByRole('button', { name, exact: true })
async function enter(username, id, width) {
	const page = await browser.newPage({
		locale: 'zh-CN',
		hasTouch: width < 500,
		viewport: { width, height: width > 500 ? 900 : 690 },
	})
	page.setDefaultTimeout(7500)
	page.on('pageerror', (e) => errors.push(e.message))
	await page.goto(url + '/projects/' + id)
	await page.locator('input[autocomplete=username]').fill(username)
	await page.locator('#password').fill(LAB_LOGIN)
	await page.locator('button[type=submit]').click()
	await btn(page, '项目公告').click()
	return page
}
const body = (p) => p.getByRole('textbox', { name: '公告正文' })
const dialog = (p) => p.locator('dialog[open]')
async function shot(p, label, width) {
	await p.screenshot({ path: out + '/notice-' + width + '-' + label + '.png' })
	assert(
		await p
			.locator('html,dialog[open],.mast')
			.evaluateAll((nodes) => nodes.every((el) => el.scrollWidth <= el.clientWidth + 1)),
		label,
	)
}
try {
	for (const width of [1440, 390, 320]) {
		const id = await setup()
		const a = await enter('mapper', id, width),
			b = await enter('editor', id, width)
		try {
			await body(a).fill('天文测绘 · 26 号')
			await btn(a, '粗体').click()
			await a.keyboard.insertText(' 北岸集合')
			await expect(body(a).locator('strong')).toHaveText('北岸集合')
			await dialog(a).locator('input').first().fill('北岸 · 远足计划')
			await body(b).fill('下午三点出发')
			await shot(a, 'edit', width)
			await btn(a, '发布公告').click()
			await expect(dialog(a).locator('.prose strong')).toHaveText('北岸集合')
			await btn(b, '发布公告').click()
			await expect(dialog(b).locator('.review')).toContainText('北岸集合')
			await expect(body(b)).toHaveText('下午三点出发')
			await shot(b, 'conflict', width)
			await btn(b, '已对照，继续修改草稿').click()
			await btn(b, '发布公告').click()
			await expect(dialog(b).locator('.prose')).toContainText('下午三点')
			const c = await enter('reader', id, width)
			await expect(dialog(c).locator('.prose')).toContainText('下午三点')
			await expect(btn(c, '编辑公告')).toHaveCount(0)
			await c.close()
			await btn(b, '编辑公告').click()
			await body(b).fill('取消这次编辑')
			await btn(b, '取消').click()
			await btn(b, '丢弃').click()
			await btn(b, '项目公告').click()
			await expect(dialog(b).locator('.prose')).toContainText('下午三点')
			await btn(b, '清除').click()
			await btn(b, '确认清除').click()
			await expect(dialog(b)).toHaveCount(0)
			await b.reload()
			await btn(b, '项目公告').click()
			await expect(body(b)).toHaveText('')
			console.log(
				ENGINE,
				width,
				'rich text, stale revision, compare/resolve, reader, cancel and clear passed',
			)
		} catch (e) {
			for (const [n, p] of [a, b].entries()) await p.screenshot({ path: out + '/notice-err-' + n + '.png' })
			console.log(errors)
			throw e
		} finally {
			await a.close()
			await b.close()
		}
	}
	assert.deepEqual(errors, [])
} finally {
	await browser.close()
}
