import assert from 'node:assert/strict'
import { expect, visit } from './notebook-fixture.mjs'

const button = (parent, name) => parent.getByRole('button', { name, exact: true })

export async function articleReceipt({ actor, legacy, picture, output }) {
	const owner = await actor('mapper', 320)
	const device = await actor('mapper', 1440)
	const outsider = await actor('reader', 390)
	const { page, context, call } = owner
	const draft = 'The evidence was saved as a new revision.'
	const newer = 'The other device added a later observation.'
	const body = page.getByRole('textbox', { name: legacy ? 'Article in Markdown' : 'Article', exact: true })
	const save = button(page.locator(legacy ? '.note-editor__actions' : '.workspace'), 'Save')
	const alert = page.getByText(legacy ? /Saving failed\. Your draft is still here/ : /Save unconfirmed/)
	const conflict = page.getByText(legacy ? 'Newer version available' : /The server has a new version/)
	const receipt = page.locator(legacy ? '.note-editor__status' : '.workspace .status')
	for (const mode of ['committed', 'blocked', 'superseded', 'gateway']) {
		const note = await call('/notes', { title: `Receipt ${mode}`, content: 'First revision.' }, 'POST', 201)
		const path = `/notes/${note.id}`
		const endpoint = (url) => url.pathname === '/api/v2' + path
		const reportWrite = (response) => {
			if (response.request().method() === 'PUT' && endpoint(new URL(response.url())))
				output('article', mode, 'PUT response', response.status())
		}
		await visit(owner, path, output)
		await expect(body).toHaveValue(note.content)
		page.on('response', reportWrite)
		const requests = []
		let drop = true
		let rejectRead = false
		let putCount = 0
		await page.route(endpoint, async (route) => {
			const method = route.request().method()
			requests.push(method)
			if (method === 'GET' && rejectRead)
				return route.fulfill({ status: 503, json: { message: 'Temporary read outage' } })
			if (method === 'PUT') {
				putCount++
				if (drop) {
					drop = false
					if (mode !== 'blocked') assert.equal((await route.fetch()).status(), 200)
					if (mode === 'gateway') return route.fulfill({ status: 408, body: 'Gateway request timeout' })
					return route.abort('failed')
				}
			}
			await route.continue()
		})
		await body.fill(draft)
		await save.tap()
		await expect(alert).toBeVisible()
		await expect(body).toHaveValue(draft)
		const committed = await device.call(path)
		assert.equal(committed.content, mode === 'blocked' ? note.content : draft)
		assert.equal(committed.revision, note.revision + (mode === 'blocked' ? 0 : 1))
		assert.equal(putCount, 1)
		await outsider.call(path, undefined, 'GET', 404)
		await outsider.call(path + '/segments', undefined, 'GET', 404)
		if (mode === 'superseded')
			await device.call(path, { ...committed, content: newer, expected_revision: committed.revision }, 'PUT')
		await picture(page, `320-article-${mode}-unconfirmed`)
		const beforeRetry = requests.length
		if (mode === 'blocked' && !legacy) {
			rejectRead = true
			const failedRead = page.waitForResponse(
				(response) => endpoint(new URL(response.url())) && response.status() === 503,
			)
			await save.tap()
			await failedRead
			await expect(alert).toBeVisible()
			await expect(body).toHaveValue(draft)
			assert.equal(putCount, 1)
			assert.equal((await device.call(path)).revision, note.revision)
			rejectRead = false
			await page.waitForTimeout(1400)
			assert.equal(putCount, 1, 'recovery does not restart a pending write')
		}
		if (legacy && mode !== 'blocked') await expect(conflict).toBeVisible()
		else await save.tap()
		if (mode === 'superseded' || (mode !== 'blocked' && legacy)) {
			await expect(conflict).toBeVisible()
			await expect(body).toHaveValue(draft)
			await button(page, legacy ? 'Review server version' : 'Compare').tap()
			const compare = page.getByRole('dialog')
			if (legacy) await expect(compare).toContainText(mode === 'superseded' ? newer : draft)
			else await expect(compare.getByRole('textbox', { name: 'Server article' })).toHaveValue(newer)
		} else await expect(receipt).toHaveText('Saved')
		const state = await device.call(path)
		assert.equal(state.content, mode === 'superseded' ? newer : draft)
		assert.equal(state.revision, note.revision + (mode === 'superseded' ? 2 : 1))
		const retry = requests.slice(beforeRetry)
		output('article receipt', mode, 'requests after explicit retry', retry.join(','), 'PUT total', putCount)
		assert.equal(putCount, mode === 'blocked' ? 2 : 1)
		assert.equal(retry[0], legacy && mode === 'blocked' ? 'PUT' : 'GET')
		await picture(page, `320-article-${mode}-resolved`)
		if (mode !== 'blocked' && legacy) await button(page.getByRole('dialog'), 'Use server version').tap()
		await page.unroute(endpoint)
		page.off('response', reportWrite)
	}
	assert.deepEqual([...owner.errors, ...device.errors, ...outsider.errors], [])
	await outsider.context.close()
	await device.context.close()
	await context.close()
}

export async function createReceipt({ actor, legacy, picture, output }) {
	const owner = await actor('mapper', 320)
	const device = await actor('mapper', 1440)
	const outsider = await actor('reader', 390)
	const { page, context } = owner
	await visit(owner, '/notes', output)
	const header = page.locator(legacy ? '.notes-page__header' : '.library header')
	const start = button(header, 'New note')
	const dialog = page.getByRole('dialog', { name: 'New note' })
	const submit = legacy ? start : button(dialog, 'Create')
	const field = dialog.getByRole('textbox', { name: 'Title' })
	const verification = page.getByRole('alert')
	const title = legacy ? 'Untitled note' : 'The unconfirmed notebook entry'
	const list = async (name = title) =>
		(await device.call('/notes?per_page=25')).items.filter((item) => item.title === name)
	const posted = []
	const keys = []
	const statuses = []
	const bodies = []
	const unguarded = []
	let dropNext = true
	let limited = false
	let rollBack = false
	const oldOrigin = process.env.RECEIPT_LEGACY_ORIGIN
	const capability = !legacy && (await device.call('/info')).creation_receipt_paths === true
	if (oldOrigin) {
		assert.match(oldOrigin, /^http:\/\/127\.0\.0\.1:\d+$/)
		assert.ok(capability, 'rollback requires the protected creation path')
	}
	const ordinary = '/api/v2/notes'
	const protectedPath = capability ? ordinary + '/with-receipt' : ordinary
	const endpoint = (url) => url.pathname === protectedPath
	assert.deepEqual(await list(), [])
	await page.route(
		(url) => endpoint(url) || url.pathname === ordinary,
		async (route) => {
			const request = route.request()
			if (request.method() !== 'POST') return route.continue()
			const data = request.postData()
			if (!endpoint(new URL(request.url()))) {
				unguarded.push(data)
				return route.continue()
			}
			const key = request.headers()['idempotency-key'] ?? ''
			keys.push(key)
			bodies.push(data)
			if (rollBack) {
				rollBack = false
				// Use the separate .81 process without forwarding candidate credentials.
				const response = await fetch(oldOrigin + protectedPath, {
					method: 'POST',
					redirect: 'manual',
					body: data,
					signal: AbortSignal.timeout(10_000),
					headers: { 'Content-Type': 'application/json', 'Idempotency-Key': key },
				})
				assert.equal(response.status, 405)
				assert.ok(response.headers.get('allow') && !response.headers.get('allow').includes('POST'))
				statuses.push(response.status)
				return route.fulfill({
					status: response.status,
					headers: {
						'Content-Type': response.headers.get('content-type'),
						Allow: response.headers.get('allow'),
					},
					body: await response.text(),
				})
			}
			if (limited) {
				limited = false
				statuses.push(429)
				return route.fulfill({ status: 429, headers: { 'Retry-After': '1' }, body: 'Temporary rate limit' })
			}
			const response = await route.fetch({ maxRedirects: 0, maxRetries: 0 })
			assert.ok(response.ok() || response.status() === 409)
			statuses.push(response.status())
			if (response.ok()) posted.push((await response.json()).id)
			if (dropNext) {
				dropNext = false
				return route.abort('failed')
			}
			await route.fulfill({ response })
		},
	)
	if (!legacy) {
		await start.tap()
		await field.fill(title)
	}
	await submit.tap()
	await expect(verification).toContainText(legacy ? /creat/i : 'Could not confirm creation')
	const afterDrop = await list()
	assert.deepEqual(
		afterDrop.map((row) => row.id),
		posted,
	)
	assert.equal(posted.length, 1)
	await outsider.call('/notes/' + posted[0], undefined, 'GET', 404)
	await picture(page, '320-create-committed-response-lost')
	const retry = legacy ? submit : dialog.getByRole('button', { name: /^(Retry creation|Create)$/ })
	if (!legacy && (await button(dialog, 'Retry creation').count())) {
		await field.fill('A different note title')
		await expect(dialog.getByRole('alert')).toContainText('The previous note may already exist')
		await expect(button(dialog, 'Create a separate note')).toBeVisible()
		await field.press('Enter')
		assert.equal(posted.length, 1)
		await picture(page, '320-create-changed-title-explicit-choice')
		await field.fill(title)
	}
	if (!legacy) {
		limited = true
		const response = page.waitForResponse(
			(response) => response.status() === 429 && endpoint(new URL(response.url())),
		)
		await retry.tap()
		await response
		await expect(verification).toContainText('Could not confirm creation')
		await expect(button(dialog, 'Retry creation')).toBeEnabled()
		assert.equal(keys.length, 2)
		assert.equal(keys[0], keys[1])
		assert.deepEqual(
			(await list()).map((row) => row.id),
			posted,
		)
		await picture(page, '320-create-still-unconfirmed-after-rate-limit')
	}
	await retry.tap()
	await expect(page).toHaveURL(/\/notes\/\d+$/)
	await expect.poll(() => posted.length).toBe(2)
	const retries = await list()
	output(
		'create returned distinct IDs after dropped receipt',
		new Set(posted).size,
		'matching stored rows',
		retries.length,
	)
	assert.equal(retries.length, legacy ? 2 : 1)
	if (legacy) assert.notEqual(posted[0], posted[1])
	else {
		assert.equal(posted[0], posted[1])
		assert.ok(keys[0], 'creation sends an idempotency key')
		assert.deepEqual(statuses, [201, 429, 201])
		assert.deepEqual(keys, [keys[0], keys[0], keys[0]])
		output('committed creation, refused retry and verified recovery statuses:', statuses.join(','))
	}
	await picture(page, '320-create-resolved-after-explicit-retry')
	if (!legacy) {
		const add = async (name, drop) => {
			await visit(owner, '/notes', output)
			await start.tap()
			await field.fill(name)
			dropNext = drop
			await submit.tap()
			if (drop) await expect(verification).toContainText('Could not confirm creation')
			else await expect(page).toHaveURL(/\/notes\/\d+$/)
		}
		if (oldOrigin) {
			const draftTitle = 'The same note after a rollback'
			const before = keys.length
			await add(draftTitle, true)
			const id = posted.at(-1)
			assert.deepEqual(
				(await list(draftTitle)).map((row) => row.id),
				[id],
			)
			rollBack = true
			const refused = page.waitForResponse(
				(response) =>
					response.status() === 405 &&
					response.request().method() === 'POST' &&
					endpoint(new URL(response.url())),
			)
			await retry.tap()
			await refused
			await expect(dialog).toBeVisible()
			await expect(field).toHaveValue(draftTitle)
			await expect(verification).toContainText('Could not confirm creation')
			await expect(button(dialog, 'Check library')).toBeEnabled()
			await expect(retry).toBeEnabled()
			await expect(page).toHaveURL(/\/notes$/)
			await picture(page, '320-create-legacy-405-retains-original-draft')
			assert.equal(keys.length, before + 2)
			assert.deepEqual(unguarded, [])
			assert.deepEqual(
				(await list(draftTitle)).map((row) => row.id),
				[id],
			)
			await retry.tap()
			await expect(page).toHaveURL(new RegExp(`/notes/${id}$`))
			assert.deepEqual(statuses.slice(before), [201, 405, 201])
			assert.deepEqual(keys.slice(before), Array(3).fill(keys[before]))
			assert.deepEqual(bodies.slice(before), Array(3).fill(bodies[before]))
			assert.deepEqual(
				(await list(draftTitle)).map((row) => row.id),
				[id],
			)
			output(
				'creation retry across .81',
				'201 lost, 405 remains unconfirmed, same key 201 returns original ID',
			)
		}
		await add(title, false)
		assert.equal((await list()).length, 2)
		assert.notEqual(posted.at(-1), posted[0])
		assert.notEqual(keys.at(-1), keys[0])

		await add('This creation expires on the client', true)
		const confirmationCount = keys.length
		await page.clock.setFixedTime(new Date(Date.now() + 11 * 60_000))
		await retry.tap()
		await expect(verification).toContainText('This creation can no longer be verified here.')
		await expect(retry).toHaveCount(0)
		assert.equal(keys.length, confirmationCount)
		await picture(page, '320-create-retry-expired-check-library')
		await button(dialog, 'Check library').tap()
		await expect(
			page.locator('.directory').getByRole('link', { name: /This creation expires on the client/ }),
		).toBeVisible()
		await page.clock.setFixedTime(new Date())

		await add('This note was changed while waiting', true)
		const contestedPath = '/notes/' + posted.at(-1)
		const contested = await device.call(contestedPath)
		const changed = await device.call(
			contestedPath,
			{ ...contested, content: 'Another device started writing.', expected_revision: contested.revision },
			'PUT',
		)
		await retry.tap()
		await expect(verification).toContainText('This creation can no longer be verified here.')
		assert.equal(statuses.at(-1), 409)
		assert.equal(keys.at(-1), keys.at(-2))
		await expect(retry).toHaveCount(0)
		assert.deepEqual(await device.call(contestedPath), changed)
		await button(dialog, 'Check library').tap()
		await expect(
			page.locator('.directory').getByRole('link', { name: /This note was changed while waiting/ }),
		).toBeVisible()
		await picture(page, '320-create-conflict-reloads-private-library')

		await add('The initial uncertain creation', true)
		await field.fill('A deliberately separate entry')
		await expect(verification).toContainText('The previous note may already exist')
		await button(dialog, 'Create a separate note').tap()
		await expect(page).toHaveURL(/\/notes\/\d+$/)
		assert.notEqual(keys.at(-1), keys.at(-2))
		assert.equal((await list('The initial uncertain creation')).length, 1)
		assert.equal((await list('A deliberately separate entry')).length, 1)
		const retainedOnDevice = await page.evaluate((key) => {
			const contains = (storage) => Object.keys(storage).some((name) => storage.getItem(name)?.includes(key))
			return contains(localStorage) || contains(sessionStorage) || location.href.includes(key)
		}, keys.at(-1))
		assert.equal(retainedOnDevice, false)
		output(
			'creation keys stay in the current attempt; expiry, simultaneous editing, separate creation and same-name creation verified',
		)
	}
	assert.deepEqual(unguarded, [])
	assert.deepEqual([...owner.errors, ...device.errors, ...outsider.errors], [])
	await outsider.context.close()
	await device.context.close()
	await context.close()
}
