import assert from 'node:assert/strict'
import { api, base, call, expect, flow, protect, users } from './sharing-flow-lab.mjs'

const mode = process.env.GUEST_RECEIPT_VIEW
assert.ok(['list', 'table', 'gantt', 'member'].includes(mode))
const legacy = process.env.EXPECT_GUEST_CREATE_DUPLICATE === '1'
const label = 'Repair transceiver housing'
const button = (page, name) => page.getByRole('button', { name, exact: true })

await flow('task creation receipt / ' + mode, async (context) => {
	const owner = await context(1366, users[0])
	const { id } = await call(owner.client, '/projects', {
		method: 'POST',
		status: 201,
		headers: owner.headers,
		data: { title: 'Visitor workshop' },
	})
	const project = '/projects/' + id
	const kind = mode === 'member' ? 'list' : mode
	const { id: view } = await call(owner.client, project + '/views', {
		method: 'POST',
		status: 201,
		headers: owner.headers,
		data: { title: 'Receipt inspection', view_kind: kind },
	})
	const actor = mode === 'member' ? owner : await context(320)
	const page = actor.page
	if (mode === 'member') await page.goto(project + '/' + view)
	else {
		const { hash } = await call(owner.client, project + '/shares', {
			method: 'POST',
			status: 201,
			headers: owner.headers,
			data: { name: 'Repair crew', permission: 1 },
		})
		protect(hash)
		await page.goto('/?view=' + view + '#share-auth-token=' + hash)
	}
	await expect(page).toHaveURL(base + project + '/' + view)
	const open = button(page, 'New task').first()
	await open.click()
	const draft = page.getByRole('textbox', { name: 'Task title' })
	await draft.fill(label)
	const scheduled = kind === 'gantt'
	const from = page.getByLabel('From', { exact: true }).last()
	const to = page.getByLabel('To', { exact: true }).last()
	if (scheduled) {
		await from.fill('2026-12-29')
		await to.fill('2026-12-31')
	}

	const receipts = []
	const endpoint = api + project + '/tasks' + (legacy ? '' : '/with-receipt')
	const throttle = !legacy && kind === 'table'
	const requests = []
	await page.route(new RegExp(`/projects/${id}/tasks(?:/with-receipt)?$`), async (route) => {
		if (route.request().method() !== 'POST') return route.fallback()
		assert.equal(new URL(route.request().url()).pathname, endpoint)
		const key = await route.request().headerValue('idempotency-key')
		const payload = route.request().postDataJSON()
		assert.equal(payload.title, label)
		if (requests.length) assert.deepEqual({ key, payload }, requests[0])
		requests.push({ key, payload })
		if (throttle && requests.length === 2) return route.fulfill({ status: 429, json: {} })
		const reply = await route.fetch({ maxRetries: 0, maxRedirects: 0 })
		assert.equal(reply.status(), 201)
		receipts.push((await reply.json()).id)
		if (receipts.length === 1) return route.abort('failed')
		return route.fulfill({ response: reply })
	})
	await draft.press('Enter')
	await expect(page.getByRole('alert')).toContainText('No receipt')
	await expect(draft).toHaveValue(label)
	assert.equal(requests.length, 1)
	assert.equal(receipts.length, 1)
	const stored = await call(owner.client, '/tasks/' + receipts[0], { headers: owner.headers })
	assert.equal(stored.title, label)
	if (scheduled) {
		assert.equal(new Date(stored.start_date).toISOString(), '2026-12-29T00:00:00.000Z')
		assert.equal(new Date(stored.end_date).toISOString(), '2026-12-31T23:59:59.000Z')
	}
	await actor.screenshot('first-201-lost')
	if (legacy) await draft.press('Enter')
	else {
		assert.match(requests[0].key, /^[a-f0-9-]{36}$/)
		await expect(draft).toHaveAttribute('readonly', '')
		if (scheduled) {
			await expect(from).toHaveAttribute('readonly', '')
			await expect(to).toHaveAttribute('readonly', '')
		}
		await draft.press('Enter')
		assert.equal(requests.length, 1)
		const retry = button(page, 'Retry this draft')
		if (throttle) {
			const limited = page.waitForResponse(
				(response) => response.status() === 429 && new URL(response.url()).pathname === endpoint,
			)
			await retry.click()
			await limited
			await expect(draft).toHaveValue(label)
			assert.equal(receipts.length, 1)
		}
		await retry.click()
	}
	await expect(draft).toHaveCount(0)
	assert.equal(requests.length, throttle ? 3 : 2)
	assert.equal(receipts.length, 2)
	assert.equal(new Set(receipts).size, legacy ? 2 : 1)
	assert.equal((await call(owner.client, '/tasks/' + receipts[1], { headers: owner.headers })).title, label)
	await actor.screenshot('after-retry')
	console.log('Guest receipt summary', {
		mode,
		requests: requests.length,
		successfulResponses: receipts.length,
		rows: new Set(receipts).size,
		throttled: throttle,
	})
})
