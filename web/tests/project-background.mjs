import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { chromium, expect as baseExpect } from '@playwright/test'

const {
	LAB_ORIGIN: base, LAB_DATABASE: database, APP_EVIDENCE: folder,
	BACKGROUND_OBSERVE: observe, BACKGROUND_CASE: scenario, SYNTHETIC_LAB_LOGIN: password, BROWSER_PATH: executablePath,
	BACKGROUND_VERSION: version,
} = process.env
assert.match(base, /^http:\/\/127\.0\.0\.1:[1-9]\d+$/)
assert.match(database, /^rehearsal_[0-9a-f]{12}_b$/)
assert(password && !process.env.DATABASE_URL)
const api = base + '/api/v2'
const expect = baseExpect.configure({ timeout: 9000 })
const browser = await chromium.launch({ executablePath })
const remote = []
const legacy = version === 'legacy'
const first = { name: 'first.jpg', mimeType: 'image/jpeg', buffer: await fixture('image.jpg') }
const second = { name: 'second.png', mimeType: 'image/png', buffer: await fixture('image-blue.png') }

function fixture(name) {
	return readFile(new URL('../../frontend/tests/fixtures/' + name, import.meta.url))
}
const digest = (data) => createHash('sha256').update(data).digest('hex')

async function actor(width, username = 'mapper') {
	const phone = width === 390
	const ctx = await browser.newContext({ locale: 'en-US', viewport: { width, height: 844 },
		hasTouch: phone, isMobile: phone, serviceWorkers: 'block' })
	await ctx.route('**/*', (route) => {
		if (new URL(route.request().url()).origin === base) return route.continue()
		remote.push('outbound browser request')
		return route.abort()
	})
	const login = await ctx.request.post(api + '/login', { data: { username, password } })
	assert.equal(login.status(), 200)
	const { token } = await login.json()
	const send = (path, options = {}) => ctx.request.fetch(api + path, {
		...options, headers: { Authorization: 'Bearer ' + token, ...options.headers },
	})
	const who = await send('/user')
	assert.equal(who.status(), 200)
	const { id } = await who.json()
	const p = await ctx.newPage()
	p.setDefaultTimeout(9000)
	await p.addInitScript(({ base, id, legacyToken }) => {
		localStorage.setItem('API_URL', base)
		if (legacyToken) localStorage.setItem('token', legacyToken)
		for (const suffix of ['auto', 'zh-CN', 'en'])
			localStorage.setItem('astering.ui.person.' + id + '.lang.' + suffix, 'en')
	}, { base, id, legacyToken: legacy ? token : undefined })
	const press = (node) => phone ? node.tap() : node.click()
	const shot = (name) => p.screenshot({ path: join(folder, name + '-' + width + '.png') })
	return { ctx, p, send, press, shot }
}

async function prepare(owner, width, title) {
	const created = await owner.send('/projects', { method: 'POST', data: { title: title + ' ' + width } })
	assert.equal(created.status(), 201)
	return '/projects/' + (await created.json()).id
}

async function begin(user, path) {
	const { p } = user
	await p.goto(base + path + '/settings/background')
	await expect(p.getByRole('heading', { name: 'Project background' })).toBeVisible()
}

async function upload(user, file) {
	const { p } = user
	await expect(p.getByRole('button', { name: 'From device' })).toBeVisible()
	await p.getByLabel('Image file').setInputFiles(file)
	await expect(p.getByRole('button', { name: 'Apply background' })).toBeEnabled()
}

async function hasBytes(owner, path, file) {
	const response = await owner.send(path + '/background')
	assert.equal(response.status(), 200)
	assert.equal(digest(await response.body()), digest(file.buffer), 'stored background differs from ' + file.name)
}

async function replace(owner, path, file) {
	const reread = await owner.send(path)
	const tag = reread.headers()['x-astering-background-etag']
	if (!legacy) assert(tag)
	const changed = await owner.send(path + '/backgrounds/upload', { method: 'PUT',
		multipart: { background: file }, headers: {
			...(tag ? { 'If-Match': tag } : {}), 'X-Vikunja-Image-Mode': 'original',
		} })
	assert.equal(changed.status(), 200)
}

async function missingReceipt(width) {
	const owner = await actor(width)
	const { p, press, shot } = owner
	const path = await prepare(owner, width, 'Concurrent landscape')
	const endpoint = api + path + '/backgrounds/upload'
	let writes = 0
	let unblock
	let didWrite
	const written = new Promise((resolve) => { didWrite = resolve })
	const deliver = new Promise((resolve) => { unblock = resolve })
	await begin(owner, path)
	await p.route(endpoint, async (route) => {
		if (++writes !== 1) return route.continue()
		const result = await route.fetch()
		didWrite(result.status())
		await deliver
		await route.abort('failed')
	})
	try {
		await upload(owner, first)
		const apply = p.getByRole('button', { name: 'Apply background' })
		await press(apply)
		assert.equal(await written, 200)
		await hasBytes(owner, path, first)
		await replace(owner, path, second)
		await hasBytes(owner, path, second)
		unblock()
		if (observe === '1') {
			await expect(apply).toBeEnabled()
			await shot('baseline-apply-available')
			const overwritten = p.waitForResponse((response) => response.url() === endpoint && response.request().method() === 'PUT')
			await press(apply)
			assert.equal((await overwritten).status(), 200)
			await hasBytes(owner, path, first)
			assert.equal(writes, 2)
			console.log(width, 'observed missing acknowledgement allowed a second write and overwrote the newer image')
			return
		}
		const status = p.getByRole('alert').filter({ hasText: 'Could not confirm the background change.' })
		await expect(status).toBeVisible()
		await expect(apply).toBeDisabled()
		await expect(p.getByRole('button', { name: 'From device' })).toBeDisabled()
		await p.keyboard.press('Enter')
		assert.equal(writes, 1)
		await hasBytes(owner, path, second)
		await shot('candidate-awaiting-check')
		const check = p.getByRole('button', { name: 'Check current background' })
		let checks = 0
		await p.route(api + path, (route) => {
			if (route.request().method() === 'GET' && ++checks === 1)
				return route.fulfill({ status: 503, json: { message: 'Temporary read failure' } })
			return route.continue()
		})
		await press(check)
		await expect(p.getByRole('alert').filter({ hasText: 'Could not check the current background.' })).toBeVisible()
		await expect(apply).toHaveCount(0)
		await expect(p.getByRole('img', { name: 'Selected image' })).toHaveCount(0)
		const actual = p.waitForResponse((response) => response.url() === api + path && response.status() === 200)
		await check.focus()
		await check.press('Enter')
		await actual
		await expect(p.getByText('Current background checked.', { exact: false })).toBeVisible()
		await expect(p.getByRole('heading', { name: 'Current background', exact: true })).toBeFocused()
		await expect(apply).toHaveCount(0)
		const visible = p.getByRole('img', { name: 'Project background', exact: true })
		await expect(visible).toBeVisible()
		const url = await visible.getAttribute('src')
		const displayed = Buffer.from(await p.evaluate(async (source) => Array.from(new Uint8Array(
			await (await fetch(source)).arrayBuffer())), url))
		assert.equal(digest(displayed), digest(second.buffer), 'checked preview differs from stored background')
		await expect(p.getByRole('button', { name: 'From device' })).toBeEnabled()
		assert.equal(writes, 1)
		await shot('candidate-checked-background')
		await upload(owner, first)
		const deliberate = p.waitForResponse((response) => response.url() === endpoint && response.status() === 200)
		await press(apply)
		await deliberate
		await hasBytes(owner, path, first)
		assert.equal(writes, 2)
		console.log(width, 'genuine upload, missing response, newer bytes preserved through failed and successful checks, explicit new selection PASS')
		const remove = p.getByRole('button', { name: 'Remove background' })
		await press(remove)
		const confirmation = p.getByRole('dialog', { name: 'Remove this background?' })
		await expect(confirmation).toBeVisible()
		await replace(owner, path, second)
		const rejected = p.waitForResponse((response) => response.url() === api + path + '/background'
			&& response.request().method() === 'DELETE')
		await press(confirmation.getByRole('button', { name: 'Confirm removal' }))
		assert.equal((await rejected).status(), 412)
		await expect(p.getByRole('alert').filter({ hasText: 'Nothing was overwritten.' })).toBeVisible()
		await expect(remove).toBeDisabled()
		await hasBytes(owner, path, second)
		await shot('candidate-stale-removal')
		await press(check)
		await expect(remove).toBeEnabled()
		await hasBytes(owner, path, second)
		console.log(width, 'removal confirmation kept its original revision and genuine 412 protected the newer image PASS')
	} finally {
		unblock()
		await owner.ctx.close()
	}
}

async function revokedWriter() {
	const owner = await actor(390)
	const writer = await actor(390, 'reader')
	const { p, press, shot } = writer
	try {
		const path = await prepare(owner, 390, 'Shared landscape')
		const granted = await owner.send(path + '/users', { method: 'POST', data: { username: 'reader', permission: 1 } })
		assert.equal(granted.status(), 201)
		await replace(owner, path, second)
		await begin(writer, path)
		await upload(writer, first)
		const preview = p.getByRole('img', { name: 'Selected image' })
		const oldUrl = await preview.getAttribute('src')
		const revoked = await owner.send(path + '/users/reader', { method: 'DELETE' })
		assert.equal(revoked.status(), 204)
		const denied = p.waitForResponse((response) => response.url() === api + path + '/backgrounds/upload'
			&& response.request().method() === 'PUT')
		await press(p.getByRole('button', { name: 'Apply background' }))
		assert.equal((await denied).status(), 403)
		const checked = p.waitForResponse((response) => response.url() === api + path && response.status() === 403)
		await press(p.getByRole('button', { name: 'Check current background' }))
		await checked
		await expect(p.getByText('This project background is unavailable.')).toBeVisible()
		await expect(preview).toHaveCount(0)
		await expect(p.getByRole('button', { name: 'Apply background' })).toHaveCount(0)
		await expect(p.getByText('Shared landscape 390', { exact: false })).toHaveCount(0)
		assert.equal(await p.evaluate((url) => fetch(url).then(() => true, () => false), oldUrl), false)
		await hasBytes(owner, path, second)
		await shot('candidate-revoked-writer')
		await press(p.locator('.art-panel').getByRole('button', { name: 'Projects', exact: true }))
		await expect(p).toHaveURL(base + '/projects')
		console.log('390 revoked writer, genuine upload and project 403, object URL released, owner bytes unchanged PASS')
	} finally {
		await writer.ctx.close()
		await owner.ctx.close()
	}
}

async function revokeOnResume() {
	const owner = await actor(390)
	const editor = await actor(390, 'reader')
	const { p, send, press, shot } = editor
	const title = 'Private access audit'
	const path = await prepare(owner, 390, title)
	const membership = path + '/users'
	assert.equal((await owner.send(membership, { method: 'POST', data: { username: 'reader', permission: 1 } })).status(), 201)
	await replace(owner, path, second)
	await begin(editor, path)
	await expect(p.getByRole('img', { name: 'Project background', exact: true })).toBeVisible()
	await upload(editor, first)
	const source = p.getByRole('img', { name: 'Selected image', exact: true })
	await expect(source).toBeVisible()
	const oldUrl = await source.getAttribute('src')
	assert.ok(oldUrl.startsWith('blob:'))
	assert.equal(await p.evaluate((url) => fetch(url).then((response) => response.ok), oldUrl), true)
	const reads = []
	const writes = []
	const changed = new Set([api + path, api + path + '/background', api + path + '/backgrounds/upload'])
	p.on('request', (request) => {
		if (changed.has(request.url()) && request.method() !== 'GET') writes.push(request.method())
	})
	p.on('response', (response) => {
		if (response.url() === api + path && response.request().method() === 'GET') reads.push(response.status())
	})
	const resume = () => p.evaluate(() => {
		document.dispatchEvent(new Event('visibilitychange'))
		document.dispatchEvent(new Event('visibilitychange'))
	})
	let failOnce = true
	await p.route(api + path, (route) => {
		if (route.request().method() !== 'GET' || !failOnce) return route.continue()
		failOnce = false
		return route.fulfill({ status: 503, json: { message: 'Temporary read failure' } })
	})
	await resume()
	await expect(p.getByText('Could not verify project access.')).toBeVisible()
	assert.deepEqual(reads, [503])
	await expect(source).toHaveCount(0)
	await expect(p.getByRole('button', { name: 'Apply background' })).toHaveCount(0)
	await shot('candidate-recheck-after-interruption')
	await press(p.getByRole('button', { name: 'Check current background' }))
	await expect(source).toHaveAttribute('src', oldUrl)
	await expect(p.getByRole('button', { name: 'Apply background' })).toBeEnabled()
	assert.equal(reads[1], 200)
	reads.length = 0
	await p.unroute(api + path)
	assert.equal((await owner.send(membership + '/reader', { method: 'DELETE' })).status(), 204)
	assert.equal((await send(path)).status(), 403)
	assert.equal((await send(path + '/background')).status(), 403)
	await p.evaluate(() => {
		window.sameBackgroundDocument = true
	})
	await resume()
	try {
		await expect(p.getByText('This project background is unavailable.')).toBeVisible({ timeout: 5000 })
	} catch (error) {
		console.log('After withdrawing membership and returning to the editor:', reads.length, 'project reads and', writes.length, 'writes')
		await shot('candidate-revoked-stale-preview')
		throw error
	}
	assert.deepEqual(reads, [403])
	assert.deepEqual(writes, [])
	assert.equal(await p.evaluate(() => window.sameBackgroundDocument), true)
	await expect(p.getByRole('button', { name: 'Apply background' })).toHaveCount(0)
	await expect(p.getByText(title, { exact: false })).toHaveCount(0)
	await expect(source).toHaveCount(0)
	assert.equal(await p.evaluate((url) => fetch(url).then(() => true, () => false), oldUrl), false)
	await hasBytes(owner, path, second)
	await shot('candidate-revoked-on-resume')
	console.log('390 resumed after authorized access was revoked; one real 403, no writes, and the object URL was released')
	await editor.ctx.close()
	await owner.ctx.close()
}

async function revokeDuringPreview() {
	const owner = await actor(390)
	const editor = await actor(390, 'reader')
	const { p, send, press, shot } = editor
	const projectTitle = 'Embankment landscape access'
	const path = await prepare(owner, 390, projectTitle)
	const membership = path + '/users'
	assert.equal((await owner.send(membership, { method: 'POST', data: { username: 'reader', permission: 1 } })).status(), 201)
	await replace(owner, path, second)
	const reads = []
	let writes = 0
	const check = () => p.evaluate(() => {
		document.dispatchEvent(new Event('visibilitychange'))
		window.dispatchEvent(new Event('online'))
	})
	const revoke = async () => {
		assert.equal((await owner.send(membership + '/reader', { method: 'DELETE' })).status(), 204)
		assert.equal((await send(path)).status(), 403)
		assert.equal((await send(path + '/background')).status(), 403)
	}
	const track = () => {
		p.on('response', (response) => {
			if (response.url() === api + path && response.request().method() === 'GET') reads.push(response.status())
		})
		p.on('request', (request) => {
			if (request.method() !== 'GET' && request.url().startsWith(api + path)) writes++
		})
	}

	try {
		if (legacy) {
			const view = (await (await send(path)).json()).views[0].id
			const route = base + path + '/settings/background'
			const read = async (target, ready) => {
				const reload = p.getByRole('button', { name: 'Reload page', exact: true })
				await p.goto(target)
				await expect(ready.or(reload)).toBeVisible()
				if (await reload.isVisible()) await p.goto(target)
				await expect(ready).toBeVisible()
			}
			await read(base + path + '/' + view, p.locator('.app-container-background'))
			await expect(p.locator('.app-container-background')).toHaveClass(/is-visible/)
			await read(route, p.locator('.project-background-setting'))
			await expect(p.locator('.cover-preview img')).toBeVisible()
			track()
			await revoke()
			await check()
			await expect(p.locator('.cover-preview img')).toBeVisible()
			await shot('legacy-revoked-still-displays-background')
			assert.deepEqual(reads, [])
			await p.reload()
			await expect.poll(() => reads.includes(403)).toBe(true)
			await expect(p.locator('.cover-preview img')).toHaveCount(0)
			assert.equal(writes, 0)
			await shot('legacy-revoked-after-reload')
			console.log('legacy rehearse visibility after true revoke, no immediate check, zero writes')
			return
		}

		await begin(editor, path)
		await expect(p.getByRole('img', { name: 'Project background', exact: true })).toBeVisible()
		await upload(editor, first)
		const selected = p.getByRole('img', { name: 'Selected image', exact: true })
		await expect(selected).toBeVisible()
		if (observe !== '1') {
			await expect(p.locator('.caption .digits')).toHaveCSS('white-space', 'nowrap')
			assert.ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
		}
		const oldUrl = await selected.getAttribute('src')
		const drive = await send('/drive/files', { method: 'POST', multipart: { file: second } })
		assert.equal(drive.status(), 200)
		const { file_id: id } = await drive.json()
		let releasePreview
		let startPreview
		const held = new Promise((resolve) => { releasePreview = resolve })
		const pending = new Promise((resolve) => { startPreview = resolve })
		await p.route(new RegExp('/drive/files/' + id + '/preview\\?size=lg$'), async (route) => {
			const upstream = await route.fetch({ maxRedirects: 0, maxRetries: 0 })
			startPreview(upstream.status())
			await held
			await route.fulfill({ response: upstream })
		})
		try {
			await press(p.getByRole('button', { name: 'Choose from Drive', exact: true }))
			const picker = p.getByRole('dialog', { name: 'Choose from Drive' })
			await press(picker.locator('[data-file="' + id + '"]'))
			assert.equal(await pending, 200)
			track()
			await revoke()
			await p.evaluate(() => { window.sameBackgroundDocument = true })
			await check()
			if (observe === '1') {
				releasePreview()
				await expect(picker).toHaveCount(0)
				await expect(selected).not.toHaveAttribute('src', oldUrl)
				await expect(p.getByText(projectTitle + ' 390', { exact: true })).toBeVisible()
				await expect(p.getByRole('button', { name: 'Apply background' })).toBeEnabled()
				assert.deepEqual(reads, [])
				await shot('candidate-revoked-while-preview-pending-before')
			} else {
				await expect(p.getByText('This project background is unavailable.')).toBeVisible()
				releasePreview()
				await expect(selected).toHaveCount(0)
				await expect(p.getByText(projectTitle + ' 390', { exact: true })).toHaveCount(0)
				await expect(p.getByRole('button', { name: 'Apply background' })).toHaveCount(0)
				assert.deepEqual(reads, [403])
				assert.equal(await p.evaluate((url) => fetch(url).then(() => true, () => false), oldUrl), false)
				await shot('candidate-revoked-while-preview-pending-after')
			}
			assert.equal(writes, 0)
			assert.equal(await p.evaluate(() => window.sameBackgroundDocument), true)
			await hasBytes(owner, path, second)
			console.log('candidate pending preview after real revoke with project reads', reads, 'and writes', writes)
		} finally {
			releasePreview()
		}
	} finally {
		await editor.ctx.close()
		await owner.ctx.close()
	}
}

try {
	if (scenario === 'revocation') await revokeOnResume()
	else if (scenario === 'pending-revocation') await revokeDuringPreview()
	else {
		for (const width of [1440, 390]) await missingReceipt(width)
		if (observe !== '1') await revokedWriter()
	}
	assert.deepEqual(remote, [])
} finally {
	await browser.close()
}
