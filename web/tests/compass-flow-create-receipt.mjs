import assert from 'node:assert/strict'

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

export async function createMediaReceipt(owner, { expect, button, shot, visit }) {
	const { page } = owner
	const text = 'Record the lower marking as the tide turns.'
	const body = page.locator('.ProseMirror[contenteditable="true"]').last()
	const save = button(page, 'Save')
	const retry = button(page, 'Retry previous save')
	const unavailable = page.getByRole('alert').filter({ hasText: 'Image unavailable.' })
	const pending = page.getByRole('alert').filter({ hasText: 'The previous save could not be confirmed.' })
	for (const ambiguous of [false, true]) {
		const name = ambiguous ? 'tide-sample-ambiguous.png' : 'tide-sample-refused.png'
		const id = await owner.upload(undefined, name)
		const { files } = await owner.call('/drive/files?search=' + name)
		const original = files.find((file) => file.file_id === id)
		assert.ok(original)
		const space = await owner.call('/compass/spaces', { title: 'Field imaging notes' }, 'POST', 201)
		const spacePath = '/compass/spaces/' + space.id
		const endpoint = '/api/v2' + spacePath + '/entries'
		const title = ambiguous ? 'Check the image after reconnecting' : 'Replace the unavailable image'
		const writes = []
		await page.route('**' + endpoint, (route) => {
			const request = route.request()
			if (request.method() !== 'POST') return route.continue()
			writes.push({ key: request.headers()['idempotency-key'], body: request.postDataJSON() })
			if (ambiguous && writes.length === 1)
				return route.fulfill({ status: 503, contentType: 'text/html', body: 'Lab gateway offline' })
			return route.continue()
		})
		const send = async (control, expected) => {
			const [response] = await Promise.all([
				page.waitForResponse(
					(reply) => reply.request().method() === 'POST' && new URL(reply.url()).pathname === endpoint,
				),
				control.tap(),
			])
			assert.equal(response.status(), expected)
			return response
		}
		const entries = async () => (await owner.call(spacePath + '/entries')).items
		await visit(page, spacePath + '/write')
		await page.getByRole('textbox', { name: 'Entry title', exact: true }).fill(title)
		await body.fill(text)
		await button(page, 'Choose from Drive').tap()
		const picker = page.getByRole('dialog', { name: 'Choose from Drive', exact: true })
		await button(picker, name).tap()
		await button(picker, 'Use selection').tap()
		await expect(picker).toHaveCount(0)
		const picture = body.locator('.cs-photo')
		await expect(picture).toHaveCount(1)
		await expect(picture.locator('img[src^="blob:"]')).toBeVisible()
		if (ambiguous) {
			await send(save, 503)
			await expect(pending).toBeVisible()
		}
		const trashed = await owner.call(
			'/drive/files/' + id,
			{ action: 'trash', revision: original.revision },
			'PATCH',
		)
		const refusal = await send(ambiguous ? retry : save, 409)
		assert.equal((await refusal.json()).code, 20104)
		await expect(unavailable).toBeVisible()
		await expect(body).toContainText(text)
		await expect(picture).toHaveCount(1)
		assert.deepEqual(await entries(), [])
		if (ambiguous) {
			await expect(pending).toBeVisible()
			await expect(retry).toBeEnabled()
			assert.deepEqual(writes[1], writes[0])
			await shot(page, '320-unavailable-image-retains-unverified-creation')
			await owner.call('/drive/files/' + id, { action: 'restore', revision: trashed.revision }, 'PATCH')
		} else {
			await expect(save).toBeEnabled()
			await expect(pending).toHaveCount(0)
			await shot(page, '320-first-save-refused-unavailable-img')
			await picture.tap()
			await button(page, 'Remove').tap()
			await expect(picture).toHaveCount(0)
		}
		const created = (await (await send(ambiguous ? retry : save, 201)).json()).id
		await expect(page).toHaveURL(new RegExp(`/compass/entries/${created}/edit$`))
		const [entry] = await entries()
		assert.equal(entry.id, created)
		assert.equal((await owner.call('/compass/entries/' + created)).image_count, ambiguous ? 1 : 0)
		assert.match(writes[0].key, uuid)
		assert.match(writes.at(-1).key, uuid)
		if (ambiguous) assert.deepEqual(writes, Array(3).fill(writes[0]))
		else assert.notEqual(writes[0].key, writes[1].key)
	}
	assert.deepEqual(owner.errors, [])
	console.log('true image refusals preserve the exact business error and keep any unresolved creation key')
	await owner.context.close()
}

export async function createReceipt(owner, { legacy, expect, button, shot, visit, actor }) {
	const { page } = owner
	const observe = legacy || process.env.COMPASS_OBSERVE_DUPLICATES === '1'
	const title = page.getByRole('textbox', { name: legacy ? 'Title' : 'Entry title', exact: true })
	const body = page.locator('.ProseMirror[contenteditable="true"]').last()
	const save = legacy ? page.locator('.compass-desk__save') : button(page, 'Save')
	const retry = button(page, 'Retry previous save')
	const separate = button(page, 'Create a separate entry')
	const message = page.getByRole('alert').filter({ hasText: /previous save/i })
	const heading = 'North embankment readings'
	const text = 'Read the upper marking before the water rises.'

	async function start(name, limit = false) {
		const space = await owner.call('/compass/spaces', { title: name }, 'POST', 201)
		const spacePath = '/compass/spaces/' + space.id
		const writePath = spacePath + '/write?kind=principle'
		const endpoint = '/api/v2' + spacePath + '/entries'
		const writes = []
		let created
		await page.route('**' + endpoint, async (route) => {
			const request = route.request()
			if (request.method() !== 'POST') return route.continue()
			writes.push({ body: request.postDataJSON(), key: request.headers()['idempotency-key'] })
			if (writes.length === 2 && limit)
				return route.fulfill({ status: 429, json: { detail: 'Lab retry throttled' } })
			if (writes.length !== 1) return route.continue()
			const upstream = await route.fetch({ maxRedirects: 0, maxRetries: 0 })
			assert.equal(upstream.status(), 201)
			created = (await upstream.json()).id
			await route.fulfill({
				status: 503,
				contentType: 'text/html',
				body: '<p>Lab gateway lost the first save receipt</p>',
			})
		})
		const send = async (control, status) => {
			const [reply] = await Promise.all([
				page.waitForResponse(
					(response) =>
						response.request().method() === 'POST' && new URL(response.url()).pathname === endpoint,
				),
				control.tap(),
			])
			assert.equal(reply.status(), status)
			return reply
		}
		const reload = button(page, 'Reload page')
		await visit(page, writePath)
		await expect(title.or(reload)).toBeVisible()
		if (await reload.isVisible()) await visit(page, writePath)
		await expect(title).toBeVisible()
		await title.fill(heading)
		await body.fill(text)
		await send(save, 503)
		assert.ok(created > 0)
		const read = () => owner.call('/compass/entries/' + created)
		const first = await read()
		assert.equal(first.title, heading)
		assert.ok(first.content.includes(text))
		assert.equal(first.revision, 1)
		await expect(title).toHaveValue(heading)
		await expect(body).toHaveText(text)
		const rows = async () => (await owner.call(spacePath + '/entries')).items.map(({ id }) => id)
		assert.deepEqual(await rows(), [created])
		return { created, first, send, writes, read, rows, spacePath, writePath }
	}

	const initial = await start('Field survey notebook', !observe)
	await shot(page, '320-new-entry-after-gateway-503')
	if (observe) {
		const duplicate = (await (await initial.send(save, 201)).json()).id
		assert.notEqual(duplicate, initial.created)
		await expect(page).toHaveURL(new RegExp(`/compass/entries/${duplicate}/edit$`))
		const second = await owner.call('/compass/entries/' + duplicate)
		assert.equal(second.title, initial.first.title)
		assert.equal(second.content, initial.first.content)
		assert.equal(second.revision, 1)
		assert.deepEqual(initial.writes[0], initial.writes[1])
		assert.deepEqual((await initial.rows()).sort(), [initial.created, duplicate].sort())
		console.log('new entry receipt loss duplicate confirmed', {
			committed: initial.created,
			duplicate,
			totalPosts: initial.writes.length,
		})
		await visit(page, initial.spacePath)
		await expect(page.getByText(heading, { exact: true })).toHaveCount(2)
		await shot(page, '320-library-two-identical-entries')
		await owner.context.close()
		return
	}

	await expect(message).toContainText('Retry it as entered or check the library.')
	assert.match(initial.writes[0].key, uuid)
	const changedTitle = heading + ', amended locally'
	await title.fill(changedTitle)
	await expect(retry).toBeDisabled()
	await title.press('Control+s')
	await expect(separate).toBeVisible()
	assert.equal(initial.writes.length, 1)
	await shot(page, '320-changed-draft-protects-previous-creation')
	await title.fill(heading)
	await expect(retry).toBeEnabled()
	await initial.send(retry, 429)
	await expect(retry).toBeEnabled()
	await expect(message).toContainText('Retry it as entered or check the library.')
	const safe = await initial.send(retry, 201)
	assert.equal((await safe.json()).id, initial.created)
	await expect(page).toHaveURL(new RegExp(`/compass/entries/${initial.created}/edit$`))
	await expect(page.getByRole('status').filter({ hasText: 'Saved · revision 1' })).toBeVisible()
	assert.equal(initial.writes.length, 3)
	assert.deepEqual(initial.writes, Array(3).fill(initial.writes[0]))
	assert.deepEqual(await initial.rows(), [initial.created])
	await shot(page, '320-previous-save-returns-original-entry')

	const conflict = await start('Estuary station notebook')
	await expect(retry).toBeEnabled()
	const visitor = await actor('reader', 1440, 900, false)
	await visitor.request(conflict.spacePath + '/entries', conflict.writes[0].body, 'POST', [403, 404], {
		'Idempotency-Key': conflict.writes[0].key,
	})
	await visitor.context.close()
	await owner.call(
		'/compass/entries/' + conflict.created,
		{
			...conflict.writes[0].body,
			title: 'Revised by another tab',
			revision: 1,
		},
		'PUT',
	)
	await conflict.send(retry, 409)
	await expect(message).toContainText('has changed or was removed')
	await expect(retry).toBeDisabled()
	assert.deepEqual(conflict.writes[1], conflict.writes[0])
	assert.deepEqual(await conflict.rows(), [conflict.created])
	assert.equal((await conflict.read()).title, 'Revised by another tab')
	await shot(page, '320-original-creation-conflicted')

	const expired = await start('Harbor station notebook')
	await expect(retry).toBeEnabled()
	await page.clock.setFixedTime(new Date(Date.now() + 11 * 60_000))
	await retry.tap()
	await expect(message).toContainText('may have succeeded')
	await expect(retry).toBeDisabled()
	assert.equal(expired.writes.length, 1)
	assert.equal(
		await page.evaluate(
			(key) => Object.values(localStorage).some((value) => value.includes(key)),
			expired.writes[0].key,
		),
		false,
	)
	await visit(page, expired.writePath)
	await expect(message).toContainText('may have succeeded')
	await expect(title).toHaveValue(heading)
	await expect(retry).toBeDisabled()
	await title.fill(changedTitle)
	await separate.tap()
	const confirm = page.getByRole('dialog', { name: 'Create a separate entry?' })
	await expect(confirm).toBeVisible()
	await expect(confirm).toContainText('Continuing creates a separate entry')
	await shot(page, '320-expired-creation-explicit-separate-confirmation')
	const fresh = await expired.send(button(confirm, 'Create separate entry'), 201)
	const { id } = await fresh.json()
	assert.notEqual(id, expired.created)
	assert.notEqual(expired.writes[0].key, expired.writes[1].key)
	assert.equal((await owner.call('/compass/entries/' + id)).title, changedTitle)
	assert.equal((await expired.read()).title, heading)
	assert.equal(expired.writes.length, 2)
	await expect(page).toHaveURL(new RegExp(`/compass/entries/${id}/edit$`))
	assert.deepEqual(owner.errors, [])
	await owner.context.close()
	console.log('creation receipt', {
		samePostKeyAfter429: true,
		explicitRejection409: true,
		crossAccountDenied: true,
		expiredRetryWrites: 0,
		explicitSeparateWrites: 1,
	})
}
