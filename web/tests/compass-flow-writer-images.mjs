import assert from 'node:assert/strict'

const driveFiles = '/api/v2/drive/files'
const firstAlt = 'The first sounding marker'
const secondAlt = 'Repeated marker further down'
const caption = 'Keep this description with the replacement.'
const lead = 'The readings before the image.'
const middle = 'The readings between both images.'
const tail = 'The readings after both images.'

async function writing(owner, entry, team = 0) {
	const file = await owner.upload(undefined, 'original-sounding.png')
	const space = await owner.call(
		'/compass/spaces',
		{ title: 'Soundings and photographs', team_id: team },
		'POST',
		201,
	)
	const row = await entry(owner, space, {
		title: 'The sounding diagram',
		content:
			`<p>${lead}</p><img data-compass-image="${file}" alt="${firstAlt}" title="${caption}">` +
			`<p>${middle}</p><img data-compass-image="${file}" alt="${secondAlt}"><p>${tail}</p>`,
	})
	return { file, space, path: `/compass/entries/${row.id}` }
}

async function png(page, color, width) {
	return Buffer.from(
		await page.evaluate(
			({ color, width }) => {
				const canvas = document.createElement('canvas')
				canvas.width = width
				canvas.height = 28
				const brush = canvas.getContext('2d')
				brush.fillStyle = color
				brush.fillRect(0, 0, canvas.width, canvas.height)
				return canvas.toDataURL('image/png').split(',')[1]
			},
			{ color, width },
		),
		'base64',
	)
}

function bmp(width, height) {
	const rowBytes = Math.ceil((width * 3) / 4) * 4
	const buffer = Buffer.alloc(54 + rowBytes * height, 0x54)
	buffer.fill(0, 0, 54)
	buffer.write('BM')
	buffer.writeUInt32LE(buffer.length, 2)
	buffer.writeUInt32LE(54, 10)
	buffer.writeUInt32LE(40, 14)
	buffer.writeInt32LE(width, 18)
	buffer.writeInt32LE(height, 22)
	buffer.writeUInt16LE(1, 26)
	buffer.writeUInt16LE(24, 28)
	buffer.writeUInt32LE(buffer.length - 54, 34)
	return { name: 'sounding-survey.bmp', mimeType: 'image/bmp', buffer }
}

export async function imageReplacement(
	owner,
	{ actor, button, entry, decoded, expect, visit, shot, password },
) {
	const { page } = owner
	const errors = []
	page.on('pageerror', (error) => errors.push(error.stack ?? error.message))
	const { file, space, path } = await writing(owner, entry)
	const photo = page.locator('.ProseMirror .cs-photo')
	const first = photo.filter({ has: page.getByAltText(firstAlt) })
	const second = photo.filter({ has: page.getByAltText(secondAlt) })
	const replaceLocal = button(page, 'Replace from device')
	const replaceDrive = button(page, 'Replace from Drive')
	const upload = page.getByRole('dialog', { name: 'Upload to Drive', exact: true })
	const uploads = []
	page.on('request', (request) => {
		if (request.method() === 'POST' && new URL(request.url()).pathname === driveFiles) uploads.push(request)
	})
	await visit(page, path + '/edit')
	await first.scrollIntoViewIfNeeded()
	await decoded(first.locator('img'))
	await second.scrollIntoViewIfNeeded()
	await decoded(second.locator('img'))
	const name = 'new-sounding.png'
	const sample = { name, mimeType: 'image/png', buffer: await png(page, '#af3c24', 56) }
	const sameName = await owner.upload(await png(page, '#396c92', 72), name)

	async function chooser() {
		const [chosen] = await Promise.all([page.waitForEvent('filechooser'), replaceLocal.tap()])
		assert.equal(chosen.isMultiple(), false)
		return chosen
	}
	async function completeUpload() {
		const [received] = await Promise.all([
			page.waitForResponse(
				(response) =>
					response.request().method() === 'POST' && new URL(response.url()).pathname === driveFiles,
			),
			button(upload, 'Start upload').tap(),
		])
		assert.equal(received.status(), 200)
		await expect(upload.getByRole('status')).toContainText('Uploaded 1 / 1')
		await button(upload, 'Done').tap()
		await expect(upload).toBeHidden()
		return received.json()
	}
	await first.tap()
	await (await chooser()).setFiles(sample)
	await button(upload, 'Cancel').tap()
	await expect(upload).toBeHidden()
	assert.equal(uploads.length, 0)
	await expect(first.locator('figcaption')).toHaveText(caption)

	await first.tap()
	const chosen = await chooser()
	// Change the active selection after opening the native picker. Its reply still belongs to the first node.
	await second.tap()
	await chosen.setFiles(sample)
	await expect(upload.getByLabel('Original', { exact: true })).toBeChecked()
	await shot(page, '320-replace-local-original-confirmation')
	const { file_id: replacement } = await completeUpload()
	assert.notEqual(replacement, sameName)
	await expect(first.locator('img')).toHaveAttribute('width', '56')
	await first.scrollIntoViewIfNeeded()
	await decoded(first.locator('img'))
	await expect.poll(() => first.locator('img').evaluate((image) => image.naturalWidth)).toBe(56)
	await expect(first.locator('figcaption')).toHaveText(caption)
	await expect(photo).toHaveCount(2)
	assert.equal(uploads.length, 1)

	async function save(expected = [replacement, file]) {
		const [saved] = await Promise.all([
			page.waitForResponse(
				(response) =>
					response.request().method() === 'PUT' && new URL(response.url()).pathname === '/api/v2' + path,
			),
			button(page, 'Save').tap(),
		])
		assert.equal(saved.status(), 200)
		const { content } = await owner.call(path)
		assert.deepEqual(
			[...content.matchAll(/data-compass-image="(\d+)"/g)].map((hit) => Number(hit[1])),
			expected,
		)
		const offsets = [lead, firstAlt, middle, secondAlt, tail].map((text) => content.indexOf(text))
		assert.ok(offsets.every((offset, index) => offset > (offsets[index - 1] ?? -1)))
		assert.ok(content.includes(caption))
	}
	await save()
	assert.deepEqual(
		await (await owner.request(`/compass/spaces/${space.id}/images/${replacement}`)).body(),
		sample.buffer,
	)
	await page.reload()
	await first.scrollIntoViewIfNeeded()
	await decoded(first.locator('img'))
	await second.scrollIntoViewIfNeeded()
	await decoded(second.locator('img'))
	await expect(first.locator('figcaption')).toHaveText(caption)
	await expect.poll(() => first.locator('img').evaluate((image) => image.naturalWidth)).toBe(56)
	await first.tap()
	const obsolete = await chooser()
	await page.locator('.ProseMirror p').first().tap()
	await page.keyboard.press('Control+Home')
	await page.keyboard.insertText('New draft prefix. ')
	await expect(page.locator('.ProseMirror p').first()).toHaveText('New draft prefix. ' + lead)
	await obsolete.setFiles(sample)
	await expect(page.getByRole('alert').filter({ hasText: 'The original image moved.' })).toBeVisible()
	await expect(upload).toHaveCount(0)
	assert.equal(uploads.length, 1)

	// Verify the separate Drive action still places an existing original directly.
	await second.tap()
	await replaceDrive.tap()
	const picker = page.getByRole('dialog', { name: 'Choose from Drive', exact: true })
	await picker.locator(`button[data-file="${replacement}"]`).tap()
	await expect(picker).toBeHidden()
	await expect(second.locator('img')).toHaveAttribute('width', '56')
	await second.scrollIntoViewIfNeeded()
	await decoded(second.locator('img'))
	await expect.poll(() => second.locator('img').evaluate((image) => image.naturalWidth)).toBe(56)
	assert.equal(uploads.length, 1)
	await shot(page, '320-replace-both-sources')

	const bitmap = bmp(32, 24)
	const bmpNotice = upload.getByText('BMP images will be converted to WebP before upload.', { exact: true })
	await second.tap()
	await (await chooser()).setFiles(bitmap)
	await expect(bmpNotice).toBeVisible()
	await expect(upload.getByLabel('Original', { exact: true })).toHaveCount(0)
	await shot(page, '320-replace-bmp-confirmation')
	await button(upload, 'Cancel').tap()
	await expect(upload).toBeHidden()
	assert.equal(uploads.length, 1)
	await second.tap()
	await (await chooser()).setFiles(bitmap)
	const { file_id: converted } = await completeUpload()
	await expect(second.locator('img')).toHaveAttribute('width', '32')
	await second.scrollIntoViewIfNeeded()
	await decoded(second.locator('img'))
	const convertedFile = await owner.request(`/compass/spaces/${space.id}/images/${converted}`)
	assert.equal(convertedFile.headers()['content-type'], 'image/webp')
	const convertedBytes = await convertedFile.body()
	assert.equal(convertedBytes.toString('ascii', 0, 4), 'RIFF')
	assert.equal(convertedBytes.toString('ascii', 8, 12), 'WEBP')
	assert.equal(uploads.length, 2)
	await expect(first.locator('figcaption')).toHaveText(caption)
	await shot(page, '320-replace-bmp-converted')
	await save([replacement, converted])

	await page.reload()
	await second.scrollIntoViewIfNeeded()
	await decoded(second.locator('img'))
	await expect.poll(() => second.locator('img').evaluate((image) => image.naturalWidth)).toBe(32)
	await first.scrollIntoViewIfNeeded()
	await decoded(first.locator('img'))

	// An authorized read can already be in flight when another tab changes the account.
	const secondTab = await owner.context.newPage()
	const account = /^(Account and display|账户与显示)$/
	await visit(secondTab, '/')
	await expect(button(secondTab, account)).toBeVisible()
	const held = Promise.withResolvers()
	const release = Promise.withResolvers()
	const imageEndpoint = `/api/v2/compass/spaces/${space.id}/images/${sameName}`
	await page.route(
		(url) => url.pathname === imageEndpoint,
		async (route) => {
			const real = await route.fetch()
			assert.equal(real.status(), 200)
			held.resolve()
			await release.promise
			await route.fulfill({ response: real }).catch(() => {})
		},
	)
	try {
		await first.tap()
		await replaceDrive.tap()
		await picker.locator(`button[data-file="${sameName}"]`).tap()
		await expect(button(page, 'Save')).toBeDisabled()
		await Promise.race([
			held.promise,
			page.waitForTimeout(10_000).then(() => assert.fail('image read was not held')),
		])
		await button(secondTab, account).click()
		await button(secondTab, /^(Sign out|退出登录)$/).click()
		await secondTab.locator('input[autocomplete="username"]').fill('reader')
		await secondTab.locator('input[autocomplete="current-password"]').fill(password)
		await button(secondTab, /^(Sign in|登录)$/).click()
		await expect(button(secondTab, account)).toBeVisible()
	} finally {
		release.resolve()
	}
	// The old editor must already have been invalidated by the account change.
	await expect(photo).toHaveCount(0)
	const audit = await actor(owner.username, 320, 844, false)
	try {
		const { content } = await audit.call(path)
		assert.ok(content.includes(`data-compass-image="${replacement}"`))
		assert.ok(content.includes(`data-compass-image="${converted}"`))
		assert.ok(!content.includes(`data-compass-image="${sameName}"`))
	} finally {
		await audit.context.close()
	}
	assert.deepEqual(errors, [])
	await owner.context.close()
}

export async function imageRecovery(owner, { actor, button, entry, decoded, expect, visit, shot }) {
	const { page } = owner
	const { file, space, path } = await writing(owner, entry)
	const photos = page.locator('.ProseMirror .cs-photo')
	const image = (alt) => page.locator('.ProseMirror').getByAltText(alt)
	const retry = button(page, 'Retry image previews')
	const remove = button(page, 'Remove unavailable images')
	const failed = page.getByText('Image unavailable', { exact: true })
	const endpoint = `/api/v2/compass/spaces/${space.id}/images/${file}`
	const matches = (url) => url.pathname === endpoint
	let requests = 0
	for (const interrupt of [
		(route) => route.fulfill({ status: 503, body: 'Lab upstream unavailable' }),
		(route) => route.abort('internetdisconnected'),
	]) {
		requests = 0
		await page.route(matches, (route) => (++requests === 1 ? interrupt(route) : route.continue()))
		await visit(page, path + '/edit')
		await expect(failed).toHaveCount(1)
		await expect(retry).toBeVisible()
		await expect(remove).toHaveCount(0)
		await expect(photos).toHaveCount(2)
		await retry.tap()
		await decoded(image(firstAlt))
		await decoded(image(secondAlt))
		await expect(retry).toHaveCount(0)
		await expect(remove).toHaveCount(0)
		await page.unroute(matches)
	}
	await shot(page, '320-image-retry-recovered-both-references')

	requests = 0
	const release = Promise.withResolvers()
	const held = Promise.withResolvers()
	const absent = { status: 404, json: { code: 20102, detail: 'Lab image absence' } }
	// A healthy file may be missing only during the initial page load. One
	// recheck should supply both previews without downloading it two more times.
	await page.route(matches, (route) => (++requests <= 2 ? route.fulfill(absent) : route.continue()))
	await page.reload()
	await photos.last().scrollIntoViewIfNeeded()
	await expect(failed).toHaveCount(2)
	await remove.tap()
	await decoded(image(firstAlt))
	await decoded(image(secondAlt))
	await expect(remove).toHaveCount(0)
	assert.equal(requests, 3)
	await page.unroute(matches)
	requests = 0
	await page.route(matches, async (route) => {
		const request = ++requests
		if (request === 1 || request === 3) return route.fulfill(absent)
		if (request !== 2) return route.continue()
		try {
			const response = await route.fetch()
			assert.equal(response.status(), 200)
			held.resolve()
			await release.promise
			await route.fulfill({ response })
		} catch (error) {
			held.reject(error)
			throw error
		}
	})
	try {
		await page.reload()
		await expect(failed).toHaveCount(1)
		await photos.last().scrollIntoViewIfNeeded()
		await expect.poll(() => requests).toBe(2)
		await held.promise
		await remove.tap()
		await expect(page.getByRole('alert').filter({ hasText: 'Could not verify the images.' })).toBeVisible()
		assert.equal(requests, 3)
		await expect(photos).toHaveCount(2)
	} finally {
		release.resolve()
	}
	await expect(page.locator('.ProseMirror img[src^="blob:"]')).toHaveCount(1)
	await retry.tap()
	await decoded(image(firstAlt))
	await decoded(image(secondAlt))
	await expect(remove).toHaveCount(0)
	await expect(photos).toHaveCount(2)
	const { content } = await owner.call(path)
	assert.equal([...content.matchAll(/data-compass-image=/g)].length, 2)
	await page.unroute(matches)
	await page.route(matches, (route) => route.fulfill(absent))
	await page.reload()
	await photos.last().scrollIntoViewIfNeeded()
	await expect(failed).toHaveCount(2)
	await remove.tap()
	await expect(photos).toHaveCount(0)
	await page.unroute(matches)
	await button(page, 'Undo').tap()
	await expect(photos).toHaveCount(2)
	await photos.first().scrollIntoViewIfNeeded()
	await decoded(image(firstAlt))
	await photos.last().scrollIntoViewIfNeeded()
	await decoded(image(secondAlt))
	await expect(remove).toHaveCount(0)
	assert.deepEqual(owner.errors, [])

	const member = await actor('reader', 320, 844)
	const team = await owner.call('/teams', { name: 'Image review team' }, 'POST', [200, 201])
	const roster = `/teams/${team.id}/members`
	await owner.request(roster, { username: 'reader' }, 'POST', [200, 201])
	const shared = await writing(owner, entry, team.id)
	const sharedEndpoint = '/api/v2/compass/spaces/' + shared.space.id + '/images/' + shared.file
	let imageReads = 0
	const sharedMatch = (url) => url.pathname === sharedEndpoint
	await member.page.route(sharedMatch, (route) => {
		if (++imageReads <= 2) return route.fulfill(absent)
		return route.continue()
	})
	const memberPhotos = member.page.locator('.ProseMirror .cs-photo')
	try {
		await visit(member.page, shared.path + '/edit')
		await memberPhotos.last().scrollIntoViewIfNeeded()
	} catch (error) {
		await shot(member.page, 'member-editor-failure').catch(() => {})
		throw error
	}
	await expect(member.page.getByText('Image unavailable', { exact: true })).toHaveCount(2)
	await owner.request(roster + '/reader', undefined, 'DELETE', [200, 204])
	const [denied] = await Promise.all([
		member.page.waitForResponse(
			(response) => new URL(response.url()).pathname === sharedEndpoint && response.status() === 404,
		),
		button(member.page, 'Remove unavailable images').tap(),
	])
	assert.equal(denied.status(), 404)
	await expect(
		member.page.getByRole('heading', { name: 'This page is unavailable to this account.' }),
	).toBeVisible()
	await expect(memberPhotos).toHaveCount(0)
	const original = await owner.call(shared.path)
	assert.equal(original.revision, 1)
	assert.equal([...original.content.matchAll(/data-compass-image=/g)].length, 2)
	assert.deepEqual(member.errors, [])
	await member.context.close()
	await owner.context.close()
}
