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
async function request(path, data, token) {
	const res = await fetch(url + '/api/v2' + path, {
		redirect: 'error',
		method: data ? 'POST' : 'GET',
		headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) },
		body: data ? JSON.stringify(data) : undefined,
	})
	assert.ok(res.ok, path + ' ' + res.status)
	return await res.json()
}
const errors = []
async function run(width, token, sea) {
	const name = '待复核 · ' + randomUUID().slice(-6)
	const task = await request('/projects/' + sea + '/tasks', { title: name }, token)
	const origin = url + '/tasks/' + task.id
	const p = await browser.newPage({
		locale: 'zh-CN',
		hasTouch: width < 500,
		viewport: { width, height: width > 500 ? 900 : 730 },
	})
	p.setDefaultTimeout(7500)
	p.on('pageerror', (e) => errors.push(e.message))
	const dialog = p.locator('dialog[open]')
	const button = (name) => p.getByRole('button', { name, exact: true })
	async function shot(label) {
		await p.screenshot({ path: out + '/labels-' + width + '-' + label + '.png' })
		assert(
			await p
				.locator('html,dialog[open],.sheet')
				.evaluateAll((nodes) => nodes.every((el) => el.scrollWidth <= el.clientWidth + 1)),
			label,
		)
	}
	try {
		await p.goto(url + '/labels')
		await p.locator('input[autocomplete=username]').fill('mapper')
		await p.locator('#password').fill(LAB_LOGIN)
		await p.locator('button[type=submit]').click()
		await button('新建标签').click()
		await dialog.locator('input[type=text]').fill(name)
		await button('#05858c').click()
		await dialog.getByRole('textbox', { name: '描述' }).fill('在交付前检查轨道与测量站位置')
		await shot('edit')
		await button('保存').click()
		await button(name).click()
		await expect(dialog).toContainText('测量站位置')
		await button('编辑标签').click()
		await dialog.locator('input[type=text]').fill(name + ' A')
		await button('保存').click()
		await button(name + ' A').waitFor()
		await p.getByRole('searchbox').fill('')
		await p.locator('.ticket').first().waitFor()
		await shot('index')
		await p.goto(origin)
		await button('添加标签').click()
		await p.getByRole('searchbox', { name: '搜索标签' }).fill(name)
		await button(name + ' A').click()
		await button('移除标签 ' + name + ' A').waitFor()
		await shot('applied')
		await p.reload()
		await button('移除标签 ' + name + ' A').click()
		await expect(p.locator('.applied')).not.toContainText(name)
		await button('添加标签').click()
		await p.getByRole('searchbox', { name: '搜索标签' }).fill(name + ' B')
		await p.getByRole('button', { name: /创建并添加/ }).click()
		await button('移除标签 ' + name + ' B').waitFor()
		await p.goto(url + '/labels')
		await p.getByRole('searchbox').fill(name)
		await button(name + ' B').click()
		await button('删除').click()
		await button('确认删除').click()
		await expect(dialog).toHaveCount(0)
		await expect(button(name + ' B')).toHaveCount(0)
		assert.equal((await request('/tasks/' + task.id, null, token)).labels?.length ?? 0, 0)
		console.log(
			ENGINE,
			width,
			'create/edit/find, attach and detach, inline label, delete without losing task passed',
		)
	} catch (e) {
		console.log(errors)
		await shot('error')
		throw e
	} finally {
		await p.close()
	}
}
try {
	const { token } = await request('/login', { username: 'mapper', password: LAB_LOGIN })
	const { items } = await request('/projects?per_page=50', null, token)
	const sea = items.find((p) => p.identifier === 'SEA').id
	for (const width of [1440, 390, 320]) await run(width, token, sea)
	assert.deepEqual(errors, [])
} finally {
	await browser.close()
}
