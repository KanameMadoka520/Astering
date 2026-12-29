import assert from 'node:assert/strict'
import { compassCreateRequest } from './compass-flow-create-receipt.mjs'

export async function writerFocus(owner, { legacy, expect, shot, visit, actor }) {
	const desktop = await actor('mapper', 1440, 900, false)
	for (const [person, width] of [
		[desktop, 1440],
		[owner, 390],
	]) {
		const { page } = person
		const space = await person.call('/compass/spaces', { title: 'Waterline notes ' + width }, 'POST', 201)
		const path = '/compass/spaces/' + space.id
		const endpoint = '/api/v2' + path + '/entries'
		const writes = []
		page.on('request', (request) => {
			if (compassCreateRequest(request, endpoint, legacy)) writes.push(request)
		})
		const writePath = path + '/write?kind=principle'
		await visit(page, writePath)
		const title = page.getByRole('textbox', { name: legacy ? 'Title' : 'Entry title', exact: true })
		const subtitle = page.getByRole('textbox', { name: 'Subtitle', exact: true })
		const quote = page.getByRole('textbox', { name: 'Epigraph', exact: true })
		const body = page.locator('.ProseMirror[contenteditable="true"]').last()
		const reload = page.getByRole('button', { name: 'Reload page', exact: true })
		await expect(title.or(reload)).toBeVisible()
		if (await reload.isVisible()) {
			console.log('writer focus bootstrap displayed the reload prompt during a read', width)
			await visit(page, writePath)
		}
		await expect(title).toBeVisible()
		if (width === 1440) await expect(title).toBeFocused()
		else {
			if (!legacy) await expect(quote).toBeHidden()
			await title.tap()
		}
		await title.fill('Keep the instruments calibrated')
		await title.press('Enter')
		await expect(subtitle).toBeFocused()
		await subtitle.fill('On preparing before each measurement')
		await subtitle.press('Enter')
		await expect(quote).toBeFocused()
		await expect(quote).toBeInViewport({ ratio: 1 })
		await quote.fill('Time the reading with the tide.')
		assert.equal(writes.length, 0)
		await shot(page, width + '-writer-enter-to-epigraph')
		await body.fill('Compare the two readings before publishing.')
		await title.focus()
		await title.evaluate((field) => field.setSelectionRange(2, 6, 'backward'))
		const [reply] = await Promise.all([
			page.waitForResponse((response) => compassCreateRequest(response.request(), endpoint, legacy)),
			title.press('Control+s'),
		])
		assert.equal(reply.status(), 201)
		const { id } = await reply.json()
		await expect(page).toHaveURL(new RegExp(`/compass/entries/${id}/edit$`))
		await expect(title).toHaveValue('Keep the instruments calibrated')
		await expect(title).toBeFocused()
		assert.deepEqual(await title.evaluate((field) => [field.selectionStart, field.selectionEnd]), [2, 6])
		if (!legacy)
			await expect(page.getByRole('status').filter({ hasText: 'Saved · revision 1' })).toBeVisible()
		const row = await person.call('/compass/entries/' + id)
		assert.equal(row.quote, 'Time the reading with the tide.')
		assert.equal(row.subtitle, 'On preparing before each measurement')
		assert.equal(row.kind, 'principle')
		assert.equal(row.revision, 1)
		assert.equal(writes.length, 1)
		assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
		assert.deepEqual(person.errors, [])
		await person.context.close()
	}
}

export async function writerReceipt(owner, { legacy, expect, button, entry, shot, visit, actor }) {
	const { page, context } = owner
	const second = await actor('mapper', 1440, 900, false)
	const space = await owner.call('/compass/spaces', { title: 'Waterline notes' }, 'POST', 201)
	const article = await entry(owner, space, {
		title: 'Notes from the pier',
		content: '<p>Read the water gauge on arrival.</p>',
		pinned: true,
		state: 'archived',
	})
	const path = '/compass/entries/' + article.id
	const endpoint = '/api/v2' + path
	const requestAt = (request, method) =>
		request.method() === method && new URL(request.url()).pathname === endpoint
	const writes = []
	page.on('request', (request) => {
		if (requestAt(request, 'PUT')) writes.push(request)
	})
	const title = page.getByRole('textbox', { name: legacy ? 'Title' : 'Entry title', exact: true })
	const body = page.locator('.ProseMirror[contenteditable="true"]').last()
	const save = legacy ? page.locator('.compass-desk__save') : button(page, 'Save')
	const alert = page.getByRole('alert').filter({ hasText: /reach the server|confirm|check the connection/i })
	const loaded = page.locator('small[role="status"]').filter({ hasText: /Saved · revision/ })
	const draft = () =>
		page.evaluate(
			({ sid, id }) => {
				for (const key of Object.keys(localStorage)) {
					if (!key.includes('draft')) continue
					try {
						const data = JSON.parse(localStorage.getItem(key))
						if (data?.spaceId === sid && data?.entryId === id) return data
					} catch {
						// Only the identified synthetic article belongs to this assertion.
					}
				}
				return null
			},
			{ sid: space.id, id: article.id },
		)
	const read = () => second.call(path)
	const patch = async (target, status) => {
		const [reply] = await Promise.all([
			page.waitForResponse((response) => requestAt(response.request(), 'PUT')),
			target.press('Control+s'),
		])
		assert.equal(reply.status(), status)
	}

	await visit(page, path + '/edit')
	await expect(title).toHaveValue(article.title)
	const originalNote = 'Check the gauges again at low tide.'
	await title.fill('Notes from the pier, after the storm')
	await body.fill(originalNote)
	await context.setOffline(true)
	try {
		await body.press('Control+s')
		await expect(alert).toBeVisible()
		await expect(body).toHaveText(originalNote)
		await expect.poll(draft).toMatchObject({
			baseRevision: article.revision,
			fields: { title: 'Notes from the pier, after the storm' },
		})
		await shot(page, '390-existing-draft-offline')
	} finally {
		await context.setOffline(false)
	}
	assert.equal((await read()).revision, article.revision)
	await page.waitForFunction(() => navigator.onLine)
	const offlineAttempts = writes.length
	await patch(body, 200)
	await expect(alert).toHaveCount(0)
	await expect.poll(draft).toBeNull()
	const first = await read()
	assert.equal(first.revision, article.revision + 1)
	assert.equal(first.state, 'archived')
	assert.equal(first.pinned, true)
	assert.ok(first.content.includes(originalNote))
	assert.equal(writes.length, offlineAttempts + 1)
	await shot(page, '390-existing-draft-caught-up')

	const nextNote = 'Compare this reading with the north gauge.'
	await body.fill(nextNote)
	let saved = 0
	let reads = 0
	let failRead = !legacy
	let expectedRevision = first.revision + 1
	let expectedContent = nextNote
	await page.route('**' + endpoint, async (route) => {
		const request = route.request()
		if (request.method() === 'GET' && saved) {
			reads++
			if (failRead) {
				failRead = false
				await route.fulfill({ status: 503, json: { detail: 'Lab verification read unavailable' } })
				return
			}
		}
		if (request.method() !== 'PUT' || saved) return route.continue()
		const upstream = await route.fetch({ maxRedirects: 0, maxRetries: 0 })
		saved = upstream.status()
		await route.fulfill({
			status: 408,
			contentType: 'text/html',
			body: '<p>Lab gateway lost the receipt</p>',
		})
	})
	await patch(body, 408)
	assert.equal(saved, 200)
	assert.equal((await read()).revision, first.revision + 1)
	await expect(body).toHaveText(nextNote)
	if (legacy) {
		await expect(page.getByText("Couldn't save. Your text is still here.", { exact: true })).toBeVisible()
		await shot(page, '390-existing-draft-receipt-missing')
		await patch(body, 409)
		await expect(button(page, 'Keep my version')).toBeVisible()
		assert.equal(writes.length, offlineAttempts + 3)
	} else {
		await expect(page.getByRole('alert').filter({ hasText: /check the saved revision/i })).toBeVisible()
		await expect.poll(() => reads).toBe(1)
		await shot(page, '390-existing-draft-receipt-unverified')
		await body.press('Control+s')
		await expect(loaded).toHaveText('Saved · revision ' + (first.revision + 1))
		await expect.poll(draft).toBeNull()
		assert.equal(reads, 2)
		assert.equal(writes.length, offlineAttempts + 2)
		assert.ok((await read()).content.includes(nextNote))
		await shot(page, '390-existing-draft-checked')

		saved = 0
		failRead = true
		const sent = 'Report the draft sent during the second outage.'
		expectedContent = 'Keep the follow-up typed while checking the saved revision.'
		await body.fill(sent)
		await patch(body, 408)
		await expect(page.getByRole('alert').filter({ hasText: /check the saved revision/i })).toBeVisible()
		const fixed = await read()
		assert.ok(fixed.content.includes(sent))
		await body.fill(expectedContent)
		const beforeVerification = writes.length
		await body.press('Control+s')
		await expect.poll(draft).toMatchObject({
			baseRevision: fixed.revision,
			fields: { content: '<p>' + expectedContent + '</p>' },
		})
		await expect(body).toHaveText(expectedContent)
		assert.equal(writes.length, beforeVerification)
		assert.ok((await read()).content.includes(sent))
		await patch(body, 200)
		expectedRevision = fixed.revision + 1
		await expect(loaded).toHaveText('Saved · revision ' + expectedRevision)
		assert.equal(writes.length, beforeVerification + 1)
	}
	assert.equal((await read()).revision, expectedRevision)
	assert.ok((await read()).content.includes(expectedContent))
	assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
	assert.deepEqual(owner.errors, [])
	await shot(page, '390-existing-draft-after-last-save')
	await second.context.close()
	await context.close()
	console.log('writer receipt', {
		offlineAttempts,
		writes: writes.length,
		verificationReads: reads,
		latest: expectedRevision,
	})
}
