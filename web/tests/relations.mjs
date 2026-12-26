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
	const name = '航测记录 ' + randomUUID().slice(-7)
	const code = 'T' + randomUUID().slice(-7)
	const project = await request('/projects', { title: name, identifier: code, parent_project_id: sea }, token)
	const view = project.views.find((v) => v.view_kind === 'kanban')
	const projectPath = '/projects/' + project.id
	const a = await request(projectPath + '/tasks', { title: name }, token)
	const b = await request(projectPath + '/tasks', { title: name + ' · 校对图例' }, token)
	const target = await request('/projects', { title: '私有工程' }, token)
	const other = await request('/projects/' + target.id + '/tasks', { title: '保密 ' + name }, token)
	const origin = url + projectPath + '/' + view.id + '?task=' + a.id
	async function open(who) {
		const p = await browser.newPage({
			locale: 'zh-CN',
			viewport: { width, height: width > 500 ? 900 : 775 },
			hasTouch: width < 500,
		})
		p.setDefaultTimeout(7500)
		p.on('pageerror', (e) => errors.push(e.message))
		await p.goto(origin)
		await p.locator('input[autocomplete=username]').fill(who)
		await p.locator('#password').fill(LAB_LOGIN)
		await p.locator('button[type=submit]').click()
		await p.locator('dialog[open] h3').filter({ hasText: name }).waitFor()
		return p
	}
	const p = await open('mapper')
	const links = p.locator('dialog[open] .links')
	const shot = async (label) => {
		await p.screenshot({ path: out + '/relations-' + width + '-' + label + '.png' })
		assert.ok(
			await p
				.locator('dialog[open],html')
				.evaluateAll((nodes) => nodes.every((el) => el.scrollWidth <= el.clientWidth + 1)),
		)
	}
	const click = (name) => links.getByRole('button', { name, exact: true }).click()
	try {
		await click('添加关联')
		await links.getByRole('searchbox').fill(code + '-2')
		await links.getByRole('button').filter({ hasText: b.title }).click()
		await click('确认')
		await expect(links.getByRole('progressbar')).toHaveAttribute('max', '1')
		await click('添加关联')
		await links.locator('select').selectOption('related')
		await links.getByRole('searchbox').fill('#' + other.id)
		await links.getByRole('button').filter({ hasText: other.title }).click()
		await expect(links).toContainText('另一个项目')
		await shot('add')
		await click('确认')
		const foreign = links.locator('.row .entry').filter({ hasText: other.title })
		await foreign.waitFor()
		await shot('show')
		await foreign.click()
		await expect(p.locator('dialog[open] h3')).toHaveText(other.title)
		await p.goBack()
		await expect(p).toHaveURL(origin)
		await foreign.waitFor()
		const read = await open('reader')
		await expect(read.locator('.links')).toContainText(b.title)
		await expect(read.locator('.links')).not.toContainText(other.title)
		await expect(read.locator('.links select,.links .ba-icon')).toHaveCount(0)
		await read.close()
		await click('解除关联 ' + b.title)
		await click('确认')
		await expect(links).not.toContainText(b.title)
		assert.ok(!(await request('/tasks/' + b.id, null, token)).related_tasks.parenttask)
		console.log(
			ENGINE,
			width,
			'search by code/ID, subtask, cross-project and back, reader isolation and removal OK',
		)
	} catch (e) {
		await p.screenshot({ path: out + '/relations-' + width + '-error.png' })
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
