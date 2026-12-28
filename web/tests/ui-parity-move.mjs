import { base, api, account, browser, project, errors, folder, engine } from './ui-parity-context.mjs'
import { expect } from '@playwright/test'
import assert from 'node:assert/strict'

async function run() {
	const writer = await account(1366, 'mapper', 910)
	const viewer = await account(1366, 'visitor', 910)
	const { p } = writer
	const request = async (client, path, data) => {
		const response = await client.ctx.request.fetch(api + path, {
			headers: client.headers,
			method: data ? 'POST' : 'GET',
			data,
		})
		assert.ok(response.ok(), path + ' ' + response.status())
		return response.json()
	}
	const dest = await request(writer, '/projects', { title: 'West cabin' })
	const locked = await request(viewer, '/projects', { title: 'East cabin' })
	await request(viewer, '/projects/' + locked.id + '/users', { username: 'mapper', permission: 0 })
	assert.equal((await request(writer, '/projects/' + locked.id)).max_permission, 0)
	const create = (title) => request(writer, '/projects/' + project + '/tasks', { title })
	const listed = await create('List item')
	const card = await create('Kanban item')
	const filtered = await create('Saved filter item')
	const filter = await request(writer, '/filters', {
		title: 'North only',
		filters: { filter: 'project = ' + project },
	})
	const virtual = await request(writer, '/projects/' + (-filter.id - 1))
	const from = await request(writer, '/projects/' + project)
	function url(group, kind) {
		const view = group.views.find((v) => v.view_kind === kind)
		assert.ok(view?.id)
		return base + '/projects/' + group.id + '/' + view.id
	}
	const source = (id, page = p) => page.locator('[data-open="' + id + '"]').first()
	const rail = (name, page = p) => page.locator('#rail .shortcuts a').filter({ hasText: name })
	const confirm = p.getByRole('dialog', { name: 'Move to project' })
	const move = confirm.getByRole('button', { name: 'Move task', exact: true })
	const writes = []
	p.on('request', (r) => {
		if (r.method() === 'PATCH' && /\/tasks\/\d+$/.test(r.url())) writes.push(r.postDataJSON())
	})
	async function open(group, kind, task, page = p) {
		await page.goto(url(group, kind))
		const toggle = page.getByRole('button', { name: 'Toggle sidebar' })
		await expect(toggle).toBeVisible({ timeout: 20000 })
		if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click()
		await expect(source(task.id, page)).toBeVisible({ timeout: 20000 })
		await expect(rail('North ridge', page)).toBeAttached({ timeout: 15000 })
	}
	async function drop(task, link, allowed = false, page = p) {
		const button = source(task.id, page)
		await link.scrollIntoViewIfNeeded()
		await button.scrollIntoViewIfNeeded()
		const a = await button.boundingBox(),
			b = await link.boundingBox()
		const before = writes.length
		await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2)
		await page.mouse.down()
		await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2, { steps: 10 })
		if (allowed) await expect(link).toHaveAttribute('data-dropping', '')
		else await expect(link).not.toHaveAttribute('data-dropping', '')
		await page.mouse.up()
		await expect(link).not.toHaveAttribute('data-dropping', '')
		if (allowed) {
			await expect(confirm).toBeVisible({ timeout: 15000 })
			await expect(confirm).toContainText('Members and authorized guests')
			await expect(confirm).toContainText('comments and files')
			await expect(confirm.getByRole('status')).toContainText('West cabin')
			await expect(move).toBeEnabled()
		} else {
			await expect(page.getByRole('dialog', { name: 'Move to project' })).toHaveCount(0)
			await expect(source(task.id, page)).toBeVisible()
		}
		assert.equal(writes.length, before)
	}
	async function commit(task) {
		const before = writes.length
		const patch = p.waitForResponse(
			(r) => r.request().method() === 'PATCH' && r.url() === api + '/tasks/' + task.id,
		)
		await move.click()
		assert.ok((await patch).ok())
		await expect(confirm).toHaveCount(0)
		await expect(source(task.id)).toHaveCount(0, { timeout: 15000 })
		assert.equal(writes.length, before + 1)
		assert.deepEqual(writes.at(-1), [
			{ op: 'test', path: '/updated', value: task.updated },
			{ op: 'test', path: '/project_id', value: project },
			{ op: 'replace', path: '/project_id', value: dest.id },
		])
		assert.equal((await request(writer, '/tasks/' + task.id)).project_id, dest.id)
	}
	const target = rail('West cabin')
	await open(from, 'list', listed)
	await drop(listed, rail('North ridge'))
	await drop(listed, rail('East cabin'))
	await drop(listed, target, true)
	await p.screenshot({ path: folder + '/confirm.png', animations: 'disabled' })
	await confirm.getByRole('button', { name: 'Cancel', exact: true }).click()
	assert.equal((await request(writer, '/tasks/' + listed.id)).project_id, project)
	assert.equal(writes.length, 0)
	await open(from, 'list', listed)
	await drop(listed, target, true)
	await commit(listed)
	console.log(
		'PASS',
		engine,
		'list, same project, read-only destination, cancel, confirmation, project receipt',
	)
	await open(from, 'kanban', card)
	await drop(card, rail('North ridge'))
	await drop(card, rail('East cabin'))
	await drop(card, p.locator('#rail a[href="/filters"]'))
	await drop(card, target, true)
	const route = api + '/tasks/' + card.id
	await p.route(route, (r) =>
		r.request().method() === 'PATCH' ? r.fulfill({ status: 503, body: '{}' }) : r.continue(),
	)
	await move.click()
	await expect(confirm.getByRole('alert')).toContainText('unconfirmed')
	assert.equal((await request(writer, '/tasks/' + card.id)).project_id, project)
	await p.unroute(route)
	await open(from, 'kanban', card)
	await drop(card, target, true)
	await commit(card)
	console.log(
		'PASS',
		engine,
		'kanban, filter shortcut, same project, read-only, simulated PATCH failure and explicit retry',
	)
	await open(from, 'kanban', filtered, viewer.p)
	await drop(filtered, rail('East cabin', viewer.p), false, viewer.p)
	await open(virtual, 'kanban', filtered)
	await drop(filtered, target, true)
	await commit(filtered)
	await open(dest, 'list', listed)
	for (const task of [listed, card, filtered]) await expect(source(task.id)).toBeVisible()
	console.log(
		'PASS',
		engine,
		'read-only source, saved filter board, all three moved tasks visible in destination',
	)
	await viewer.ctx.close()
	await writer.ctx.close()
}
try {
	await run()
	assert.deepEqual(errors, [])
} finally {
	await browser.close()
}
