import { base, api, account, browser, project, errors, engine } from './ui-parity-context.mjs'
import { expect } from '@playwright/test'
import assert from 'node:assert/strict'

const root = '/projects/' + project
const button = (p, name) => p.getByRole('button', { name, exact: true })

async function request(actor, path, body, method = body ? 'POST' : 'GET', code) {
	const res = await actor.ctx.request.fetch(api + path, { headers: actor.headers, method, data: body })
	if (code) assert.equal(res.status(), code, method + ' ' + path)
	else assert.ok(res.ok(), method + ' ' + path + ' ' + res.status())
	return res.status() === 204 ? undefined : res.json()
}

async function verifyFailure(actor, otherWriter) {
	const { p } = actor
	const { views } = await request(actor, root)
	const list = views.find(({ view_kind }) => view_kind === 'list')
	const url = base + root + '/' + list.id
	const candidate = await request(actor, root + '/tasks', { title: 'Delete after a transient failure' })
	const changed = await request(actor, root + '/tasks', { title: 'Changed before retry' })
	const details = p.locator('dialog.detail')
	const confirmation = p.getByRole('dialog', { name: 'Delete this task?', exact: true })
	const entry = (task) => p.locator('[data-open="' + task.id + '"]').first()
	const remove = (task) => {
		const path = '/tasks/' + task.id
		return p.waitForResponse(
			(response) => response.url() === api + path && response.request().method() === 'DELETE',
		)
	}
	await p.goto(url)
	const path = '/tasks/' + candidate.id
	let writes = 0
	const rereads = []
	await p.route(api + path, (route) => {
		if (route.request().method() !== 'DELETE') return route.fallback()
		if (++writes > 1) return route.continue()
		return route.fulfill({ status: 503, json: { title: 'Temporary test failure', status: 503 } })
	})
	p.on('response', (response) => {
		if (response.url().split('?')[0] === api + path && response.request().method() === 'GET')
			rereads.push(response.status())
	})
	await entry(candidate).click()
	await button(details, 'Delete task').click()
	await expect(confirmation).toContainText(candidate.title)
	const initialReads = rereads.length
	let response = remove(candidate)
	await button(confirmation, 'Delete task').click()
	assert.equal((await response).status(), 503)
	const retry = button(confirmation, 'Retry delete')
	await expect(retry).toBeEnabled()
	assert.ok(rereads.slice(initialReads).includes(200))
	assert.equal((await request(actor, path)).title, candidate.title)
	assert.equal(writes, 1)
	await expect(p).toHaveURL(url + '?task=' + candidate.id)
	response = remove(candidate)
	await retry.click()
	assert.equal((await response).status(), 204)
	await expect(confirmation).toBeHidden()
	await expect(details).toBeHidden()
	await expect(entry(candidate)).toHaveCount(0)
	await expect(entry(changed)).toBeVisible()
	assert.equal(writes, 2)
	await request(actor, path, undefined, 'GET', 404)

	const other = '/tasks/' + changed.id
	let staleWrites = 0
	await p.route(api + other, async (route) => {
		if (route.request().method() !== 'DELETE') return route.fallback()
		staleWrites++
		await request(otherWriter, other, { title: 'New title while deletion was pending' }, 'PATCH')
		await route.fulfill({ status: 503, json: { title: 'Temporary test failure', status: 503 } })
	})
	await entry(changed).click()
	await button(details, 'Delete task').click()
	response = remove(changed)
	await button(confirmation, 'Delete task').click()
	assert.equal((await response).status(), 503)
	await expect(confirmation).toBeHidden()
	await expect(
		details.getByText('This changed. Check the latest version before editing.', { exact: true }),
	).toBeVisible()
	await expect(
		details.getByRole('heading', { name: 'New title while deletion was pending', exact: true }),
	).toBeVisible()
	assert.equal(staleWrites, 1)
	assert.equal((await request(actor, other)).title, 'New title while deletion was pending')
	console.log(
		'PASS',
		engine,
		'503 verified task identity and retried in same drawer, concurrent edit revoked retry',
	)
}

async function verifyUnknown(actor) {
	const { p } = actor
	const { views } = await request(actor, root)
	const list = views.find(({ view_kind }) => view_kind === 'list')
	const url = base + root + '/' + list.id
	const details = p.locator('dialog.detail')
	const confirmation = p.getByRole('dialog', { name: 'Delete this task?', exact: true })
	for (const [status, message] of [
		[404, 'The task could not be found. Check the project.'],
		[403, 'No access. Go back and check your permissions.'],
	]) {
		const task = await request(actor, root + '/tasks', { title: 'Unconfirmed task deletion ' + status })
		const path = '/tasks/' + task.id
		let writes = 0
		await p.route(
			(u) => u.origin + u.pathname === api + path,
			async (route) => {
				const method = route.request().method()
				if (method === 'DELETE') {
					writes++
					if (status === 404) {
						assert.equal((await route.fetch()).status(), 204)
						return route.abort()
					}
					return route.fulfill({ status: 503, json: { title: 'Temporary test failure', status: 503 } })
				}
				if (method === 'GET' && writes && status === 403)
					return route.fulfill({ status: 403, json: { title: 'Forbidden', status: 403 } })
				return route.continue()
			},
		)
		await p.goto(url)
		await p
			.locator('[data-open="' + task.id + '"]')
			.first()
			.click()
		await button(details, 'Delete task').click()
		const checked = p.waitForResponse(
			(response) =>
				response.url().split('?')[0] === api + path &&
				response.request().method() === 'GET' &&
				response.status() === status,
		)
		await button(confirmation, 'Delete task').click()
		await checked
		await expect(confirmation).toBeHidden()
		await expect(p.getByText(message, { exact: true }).first()).toBeVisible()
		await expect(button(p, 'Retry delete')).toHaveCount(0)
		assert.equal(writes, 1)
		if (status === 404) await request(actor, path, undefined, 'GET', 404)
		else assert.equal((await request(actor, path)).title, task.title)
	}
	console.log('PASS', engine, 'lost successful receipt and forbidden verification differ, neither retries')
}

try {
	const writer = await account(1366, 'mapper', 910)
	const editor = await account(1366, 'reader', 910)
	await request(writer, root + '/users', { username: 'reader', permission: 1 })
	await verifyFailure(writer, editor)
	await verifyUnknown(writer)
	assert.deepEqual(errors, [])
} finally {
	await browser.close()
}
