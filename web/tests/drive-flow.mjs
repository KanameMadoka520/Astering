import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { chromium, firefox, webkit, expect as baseExpect } from '@playwright/test'
import { driveOwnership, driveSurfaces } from './drive-flow-ownership.mjs'
import { driveLibrary } from './drive-flow-library.mjs'
import { driveReferenceChain } from './drive-flow-reference-chain.mjs'
import { uploadBatch } from './drive-flow-upload-batch.mjs'

const {
	LAB_ORIGIN: origin,
	LAB_DATABASE: database,
	DRIVE_EVIDENCE: output,
	DRIVE_VERSION: version,
	DRIVE_SUITE: suite,
	SYNTHETIC_LAB_LOGIN: password,
	ENGINE: engine,
} = process.env
assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/)
assert.match(database, /^rehearsal_[0-9a-f]{12}_b$/)
assert.ok(output && password && !process.env.DATABASE_URL)
const legacy = version === 'legacy'
const headed = process.env.DRIVE_HEADED === '1'
const expect = baseExpect.configure({ timeout: 12_000 })
const browser = await { chromium, firefox, webkit }[engine].launch({
	executablePath: process.env.BROWSER_PATH,
	headless: !headed,
	...(engine === 'chromium' && {
		args: ['--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'],
	}),
})
const button = (root, name) => root.getByRole('button', { name, exact: true })
const fixture = (name, buffer = Buffer.from('Synthetic Drive record: ' + name), mimeType = 'text/plain') => ({
	name,
	buffer,
	mimeType,
})
const picture = fixture(
	'private-field-photograph.png',
	await readFile(new URL('./fixtures/image-blue.png', import.meta.url)),
	'image/png',
)
const interrupted = new WeakMap()

async function actor(username, width = 390, height = 844) {
	const context = await browser.newContext({
		locale: 'en-US',
		viewport: { width, height },
		reducedMotion: 'reduce',
		serviceWorkers: 'block',
		hasTouch: width < 600,
		isMobile: width < 600 && engine !== 'firefox',
	})
	const external = new Set()
	context.on('request', (request) => {
		const url = new URL(request.url())
		if (!['blob:', 'data:'].includes(url.protocol) && url.origin !== origin) external.add(url.origin)
	})
	if (!['cache', 'taskcache'].includes(suite))
		await context.route('**/*', (route) => {
			const url = new URL(route.request().url())
			return url.origin === origin || ['blob:', 'data:'].includes(url.protocol)
				? route.continue()
				: route.abort()
		})
	if (username.startsWith('drive-parity-')) {
		const registered = await context.request.post(origin + '/api/v2/register', {
			data: { username, password, language: 'en', email: username + '@example.test' },
			maxRedirects: 0,
		})
		assert.equal(registered.status(), 201, 'new synthetic Drive parity account')
	}
	const login = await context.request.post(origin + '/api/v2/login', { data: { username, password } })
	assert.equal(login.status(), 200, 'synthetic account sign-in')
	const { token } = await login.json()
	assert.ok(token)
	if (legacy)
		await context.addInitScript(
			({ origin, token }) => {
				localStorage.setItem('API_URL', origin)
				if (!sessionStorage.getItem('drive-test-account')) {
					localStorage.setItem('token', token)
					sessionStorage.setItem('drive-test-account', 'ready')
				}
			},
			{ origin, token },
		)
	const page = await context.newPage()
	page.setDefaultTimeout(13_000)
	const errors = []
	page.on('pageerror', (error) => errors.push(error.name))
	page.on('requestfailed', (request) => {
		if (request.failure()?.errorText.includes('ERR_NETWORK_CHANGED'))
			interrupted.set(page, (interrupted.get(page) ?? 0) + 1)
	})
	async function request(path, data, method, status = 200, headers = {}) {
		const response = await context.request.fetch(origin + '/api/v2' + path, {
			method: method ?? (data === undefined ? 'GET' : 'POST'),
			headers: { authorization: 'Bearer ' + token, ...headers },
			data,
			maxRedirects: 0,
		})
		assert.ok([status].flat().includes(response.status()), `${path} status ${response.status()}`)
		return response
	}
	async function upload(file) {
		const response = await context.request.post(origin + '/api/v2/drive/files', {
			headers: { authorization: 'Bearer ' + token },
			multipart: { file },
		})
		assert.equal(response.status(), 200, 'synthetic Drive upload')
		return response.json()
	}
	const call = async (...args) => (await request(...args)).json()
	const list = (name, trash = false) => call('/drive/files?' + new URLSearchParams({ search: name, trash }))
	const mutate = (file, action, changes = {}) =>
		call('/drive/files/' + file.file_id, { revision: file.revision, action, ...changes }, 'PATCH')
	await request('/user/settings/general', { language: 'en' }, 'PATCH', [200, 204, 304], {
		'content-type': 'application/merge-patch+json',
	})
	return { context, page, errors, external, token, request, call, upload, mutate, list }
}

async function visit(page, path) {
	for (let attempt = 1; attempt <= 3; attempt++) {
		const before = interrupted.get(page) ?? 0
		let retry = false
		try {
			await page.goto(origin + path)
		} catch (error) {
			if (!error.message.includes('ERR_NETWORK_CHANGED')) throw error
			retry = true
		}
		if (!retry && (interrupted.get(page) ?? 0) === before) return
		console.log(version, 'ERR_NETWORK_CHANGED during read navigation', attempt)
		await page.waitForTimeout(500 * attempt)
	}
	throw new Error('Loopback navigation repeatedly interrupted by host network changes')
}

const drive = (page) => page.locator(legacy ? '.drive-browser' : '.drive-ui.browser')
const cards = (page) => drive(page).locator(legacy ? '.drive-card' : '[data-file]')
const search = (page) => drive(page).getByRole('searchbox')
const row = (page, name) => cards(page).filter({ hasText: name })
const trash = (page) => button(drive(page), legacy ? 'Recycle bin' : 'Trash')
const modal = (page) => page.getByRole('dialog')
const command = (page, name) => button(modal(page), name)

async function shot(page, name) {
	await page.evaluate(() => document.fonts.ready)
	const overflow = await page.evaluate(() => {
		const containers = [
			document.documentElement,
			...document.querySelectorAll('.drive-ui.browser, .drive-ui.library, .drive-ui.library .sheet, .storage-ui'),
		]
		return Math.max(...containers.map((item) => item.scrollWidth - item.clientWidth))
	})
	assert.ok(overflow <= 1, `${name} overflows by ${overflow}px`)
	await page.screenshot({ path: join(output, name + '.png'), animations: 'disabled' })
}

async function idle(page, selector) {
	const root = page.locator(selector).first()
	await expect(root).toBeVisible()
	const repeating = await root.evaluate(
		(el) =>
			el
				.getAnimations({ subtree: true })
				.filter((animation) => animation.effect?.getTiming().iterations === Infinity).length,
	)
	assert.equal(repeating, 0)
}

async function decoded(image) {
	await expect(image).toBeVisible()
	await expect(image).toHaveAttribute('src', /^blob:/)
	await expect.poll(() => image.evaluate((img) => img.complete && img.naturalWidth > 0)).toEqual(true)
}

async function watchHTTP({ page, context }, path) {
	assert.equal(engine, 'chromium', 'Browser HTTP revalidation evidence requires CDP')
	const cdp = await context.newCDPSession(page)
	await cdp.send('Network.enable')
	await cdp.send('Network.setCacheDisabled', { cacheDisabled: false })
	const facts = new Map()
	const byId = (id) => {
		if (!facts.has(id)) facts.set(id, {})
		return facts.get(id)
	}
	const header = (headers, key) => Object.entries(headers).find(([name]) => name.toLowerCase() === key)?.[1]
	const calls = () => [...facts.values()].filter((item) => path(item.path) && item.method === 'GET')
	cdp.on('Network.requestWillBeSent', ({ requestId, request }) => {
		Object.assign(byId(requestId), { path: new URL(request.url).pathname, method: request.method })
	})
	cdp.on('Network.requestWillBeSentExtraInfo', ({ requestId, headers }) => {
		byId(requestId).ifNoneMatch = header(headers, 'if-none-match')
	})
	cdp.on('Network.responseReceivedExtraInfo', ({ requestId, headers, statusCode }) => {
		Object.assign(byId(requestId), {
			status: statusCode,
			etag: header(headers, 'etag'),
			cache: header(headers, 'cache-control'),
			vary: header(headers, 'vary'),
		})
	})
	return calls
}

async function cache(owner) {
	const { page } = owner
	const member = await actor('reader')
	const file = await owner.upload(picture)
	const path = '/api/v2/drive/files/' + file.file_id + '/preview'
	const calls = await watchHTTP(owner, (url) => url === path)
	await visit(page, '/drive')
	const thumbnail = row(page, picture.name).locator('img')
	await decoded(thumbnail)
	await expect.poll(() => calls().some((item) => item.status === 200 && item.etag)).toBe(true)
	const first = calls().find((item) => item.status === 200)
	assert.match(first.cache, /private/)
	assert.match(first.cache, /no-cache/)
	assert.match(first.vary, /authorization/i)
	assert.match(first.vary, /cookie/i)
	if (legacy) await visit(page, '/drive')
	else {
		// Leaving the Drive releases its in-memory previews while preserving
		// the current document's Authorization value for HTTP revalidation.
		await button(page, 'Storage').click()
		await expect(page.getByRole('heading', { name: 'Storage', exact: true })).toBeVisible()
		await expect(thumbnail).toHaveCount(0)
		await page.evaluate(() => history.back())
		await expect(page).toHaveURL(origin + '/drive')
	}
	await decoded(thumbnail)
	await expect
		.poll(() =>
			calls()
				.filter((item) => item.status === 304)
				.map((item) => item.ifNoneMatch),
		)
		.toContain(first.etag)
	await shot(page, 'owner-preview-390')
	const read = (url, token, etag) =>
		page.evaluate(
			async ({ url, token, etag }) => {
				const headers = {}
				if (token) headers.Authorization = 'Bearer ' + token
				if (etag) headers['If-None-Match'] = etag
				const response = await fetch(url, { credentials: 'include', headers })
				const body = await response.blob()
				return { status: response.status, cache: response.headers.get('Cache-Control'), type: body.type }
			},
			{ url, token, etag },
		)
	for (let i = 0; i < 2; i++) {
		const metadata = await read('/api/v2/user', owner.token)
		assert.equal(metadata.status, 200)
		assert.match(metadata.cache, /no-store/)
		assert.match(metadata.type, /json/)
	}
	// A second, distinct file keeps the first still readable for the account
	// switch below. Both requests before and after purge use the same bearer.
	const removed = await owner.upload({ ...picture, name: 'cache-removed.png' })
	assert.notEqual(removed.file_id, file.file_id)
	const purgedPath = '/api/v2/drive/files/' + removed.file_id + '/preview'
	const valid = await read(purgedPath, owner.token)
	assert.equal(valid.status, 200)
	assert.match(valid.type, /^image\//)
	const recycled = await owner.mutate(removed, 'trash')
	await owner.mutate(recycled, 'purge', { confirm: true, confirm_name: removed.file.name })
	const unavailable = await read(purgedPath, owner.token)
	assert.equal(unavailable.status, 404)
	assert.doesNotMatch(unavailable.type, /^image\//)
	await visit(page, '/drive')
	await decoded(thumbnail)
	await expect(row(page, removed.file.name)).toHaveCount(0)
	console.log(
		version,
		'same-owner preview revalidated after purge, denied with 404, still absent after reload',
	)
	const unauthorized = await read(path, member.token, first.etag)
	assert.ok([403, 404].includes(unauthorized.status))
	assert.doesNotMatch(unauthorized.type, /image/)
	if (legacy) {
		await page.evaluate((token) => localStorage.setItem('token', token), member.token)
		await visit(page, '/drive')
	} else {
		const formerURL = await thumbnail.getAttribute('src')
		await page.evaluate(() => {
			window.driveCacheDocument = true
		})
		await page.locator('.identity').click()
		await button(page, 'Remember and switch').click()
		await page.locator('input[autocomplete=username]').fill('reader')
		await page.locator('#password').fill(password)
		await button(page, 'Sign in').click()
		await expect(page.locator('.identity')).toBeVisible()
		assert.equal(await page.evaluate(() => window.driveCacheDocument), true)
		const formerImageExists = await page.evaluate(async (url) => {
			try {
				return (await fetch(url)).ok
			} catch {
				return false
			}
		}, formerURL)
		assert.equal(formerImageExists, false)
		await visit(page, '/drive')
	}
	await expect(trash(page)).toBeVisible()
	await expect(row(page, picture.name)).toHaveCount(0)
	const switched = await read(path, member.token, first.etag)
	assert.ok([403, 404].includes(switched.status))
	assert.doesNotMatch(switched.type, /image/)
	const persisted = await page.evaluate(async (path) => {
		if (!('caches' in window)) return false
		return !!(await caches.match(new URL(path, location.origin), { ignoreSearch: true, ignoreVary: true }))
	}, path)
	assert.equal(persisted, false)
	await shot(page, 'switched-account-390')
	assert.equal(member.external.size, 0)
	await member.context.close()
	console.log(
		version,
		'private preview 200 → 304; revalidation after switching denied with status',
		switched.status,
	)
}

async function expectVisibleUpload(page, name) {
	const input = drive(page).locator('input[type=file]')
	await expect(input).toHaveCount(1)
	await input.setInputFiles(fixture(name))
	if (!legacy) {
		await command(page, 'Start upload').click()
		await expect(modal(page).getByRole('status')).toContainText('Uploaded 1 / 1')
		await command(page, 'Done').click()
	}
	await expect(row(page, name)).toBeVisible()
	await expect(search(page)).toHaveValue('')
}

async function browse(owner) {
	const { page } = owner
	await owner.upload(picture)
	await visit(page, '/drive')
	await expect(row(page, picture.name)).toBeVisible()
	await page.setViewportSize({ width: 320, height: 760 })
	await decoded(row(page, picture.name).locator('img'))
	await shot(page, 'drive-assets-320')
	await page.evaluate(() => {
		window.driveFlowDocument = true
	})
	if (legacy) await search(page).fill('missing-survey-area')
	else {
		await drive(page).evaluate((panel) => {
			const query = panel.querySelector('input[type=search]')
			query.value = 'missing-survey-area'
			query.dispatchEvent(new Event('input', { bubbles: true }))
			const input = panel.querySelector('input[type=file]')
			const transfer = new DataTransfer()
			transfer.items.add(new File(['A staged upload'], 'staged-during-search.txt', { type: 'text/plain' }))
			input.files = transfer.files
			input.dispatchEvent(new Event('change', { bubbles: true }))
		})
		// Debounced search must not discard a file selected during the same interaction.
		await page.waitForTimeout(500)
		await expect(command(page, 'Start upload')).toBeVisible()
		await command(page, 'Cancel').click()
		assert.equal((await owner.list('staged-during-search.txt')).total, 0)
	}
	await expect(cards(page)).toHaveCount(0)
	await expectVisibleUpload(page, 'selected-from-search.txt')
	await trash(page).click()
	await expect(cards(page)).toHaveCount(0)
	await shot(page, 'drive-trash-320')
	if (!legacy && (await drive(page).locator('input[type=file]').count())) {
		await drive(page).locator('input[type=file]').setInputFiles(fixture('cancel-from-trash.txt'))
		await command(page, 'Cancel').click()
		await expect(page.getByText('Trash is empty', { exact: true })).toBeVisible()
		assert.equal((await owner.list('cancel-from-trash.txt')).total, 0)
	}
	await expectVisibleUpload(page, 'selected-from-trash.txt')
	assert.equal(await page.evaluate(() => window.driveFlowDocument), true)
	for (const name of ['selected-from-search.txt', 'selected-from-trash.txt'])
		assert.equal((await owner.list(name)).total, 1)
	await idle(page, legacy ? '.drive-browser' : '.drive-ui.browser')
	await owner.request('/user/settings/general', { language: 'zh-CN' }, 'PATCH', [200, 204], {
		'content-type': 'application/merge-patch+json',
	})
	await visit(page, '/drive')
	await expect(page.getByRole('heading', { name: '我的网盘', exact: true })).toBeVisible()
	await shot(page, 'drive-assets-zh-320')
	console.log(version, 'uploads from search and Trash found in the Drive without loading another document')
}

async function selectPage(page) {
	const enter = button(page, legacy ? 'Select files' : 'Select')
	if (await enter.isVisible()) await enter.click()
	await button(page, legacy ? 'Select current page' : 'Select page').click()
}

async function recycleSelection(page, count) {
	await button(page, legacy ? 'Move selected to recycle bin' : 'Move to trash').click()
	const confirm = legacy
		? command(page, 'Apply to eligible files')
		: command(page, 'Confirm Move to trash · ' + count)
	await expect(confirm).toBeDisabled()
	await modal(page).getByRole('checkbox').check()
	await confirm.click()
}

async function batch(owner) {
	const { page } = owner
	const duplicateA = fixture('repeat-report.txt', Buffer.from('weather report A'))
	const duplicateB = fixture('repeat-report.txt', Buffer.from('weather report B'))
	const first = await owner.upload(duplicateA)
	const second = await owner.upload(duplicateB)
	assert.notEqual(first.file_id, second.file_id)
	// Use a category to identify one of the two same-name records.
	const category = 'Survey archive'
	const edited = await owner.mutate(second, 'edit', { name: duplicateB.name, category, pinned: false })
	const witness = await owner.upload(fixture('survey-archive-index.txt'))
	await owner.mutate(witness, 'edit', { name: witness.file.name, category, pinned: true })
	const categoryQuery = '/drive?category=' + encodeURIComponent(category)
	await visit(page, legacy ? '/drive' : categoryQuery)
	if (legacy) await drive(page).locator('select').first().selectOption({ label: category })
	await expect(cards(page)).toHaveCount(2)
	await expect(row(page, duplicateA.name)).toHaveCount(1)
	await button(page, legacy ? 'Select files' : 'Select').click()
	const chosen = row(page, duplicateB.name)
	if (legacy) {
		await chosen.locator('.drive-preview').click()
		await expect(chosen).toHaveClass(/is-selected/)
	} else await chosen.click()
	await recycleSelection(page, 1)
	const result = legacy
		? modal(page).locator('.drive-batch-review[data-stage=results]')
		: modal(page).getByRole('status').filter({ hasText: 'Done 1 / 1' })
	await expect(result).toBeVisible()
	await shot(page, 'duplicate-recycled-390')
	await command(page, legacy ? 'Close' : 'Done')
		.last()
		.click()
	const copies = await owner.list(duplicateA.name)
	assert.equal(copies.total, 1)
	assert.equal(copies.files[0].file_id, first.file_id)
	assert.equal((await owner.list(duplicateA.name, true)).files[0].file_id, edited.file_id)
	const originalA = await owner.request('/drive/files/' + first.file_id + '/download')
	assert.deepEqual(await originalA.body(), duplicateA.buffer)
	await visit(page, '/drive')
	await trash(page).click()
	await expect(row(page, duplicateB.name)).toBeVisible()
	await selectPage(page)
	await button(page, legacy ? 'Restore selected' : 'Restore').click()
	await command(page, legacy ? 'Apply to eligible files' : 'Confirm Restore · 1').click()
	await expect(result).toBeVisible()
	await command(page, legacy ? 'Close' : 'Done')
		.last()
		.click()
	assert.equal((await owner.list(duplicateA.name)).total, 2)
	const originalB = await owner.request('/drive/files/' + second.file_id + '/download')
	assert.deepEqual(await originalB.body(), duplicateB.buffer)

	for (let index = 1; index <= 61; index++) await owner.upload(fixture('paginated-record-' + index + '.txt'))
	await visit(page, '/drive')
	const searched = page.waitForResponse(
		(response) => new URL(response.url()).searchParams.get('search') === 'paginated-record-',
	)
	await search(page).fill('paginated-record-')
	await searched
	await expect(cards(page)).toHaveCount(60)
	await selectPage(page)
	await expect(drive(page).getByText(legacy ? '60 selected' : /Selected\s+60 \/ 60/)).toBeVisible()
	await button(page, legacy ? 'Next' : 'Next page').click()
	await expect(cards(page)).toHaveCount(1)
	await expect(button(page, legacy ? 'Select files' : 'Select')).toBeVisible()
	await selectPage(page)
	await recycleSelection(page, 1)
	await expect(result).toBeVisible()
	await shot(page, 'last-page-result-390')
	await command(page, legacy ? 'Close' : 'Done')
		.last()
		.click()
	await expect(cards(page)).toHaveCount(60)
	console.log(
		version,
		'same-name originals recycle and restore independently; final page result remains before page correction',
	)
}

async function batchfields(owner) {
	const { page } = owner
	const review = modal(page)
	const batchRows = review.locator(legacy ? '.drive-batch-review__files > li' : 'ul > li')
	const from = (item) => batchRows.filter({ hasText: item.file.name })
	const confirm = (action, count) =>
		command(page, legacy ? 'Apply to eligible files' : `Confirm ${action} · ${count}`)
	const status = (done, total) =>
		legacy
			? review.locator('.drive-batch-review[data-stage=results]')
			: review.getByRole('status').filter({ hasText: `Done ${done} / ${total}` })
	async function finish(done, total = done) {
		await expect(status(done, total)).toBeVisible()
		const completed = legacy
			? batchRows.filter({ hasText: 'Completed' })
			: batchRows.locator('[data-status=ok]')
		await expect(completed).toHaveCount(done)
	}
	async function closeResult() {
		await command(page, legacy ? 'Close' : 'Done')
			.last()
			.click()
		await expect(review).toHaveCount(0)
	}
	async function filter(prefix, count) {
		const field = search(page)
		if ((await field.inputValue()) !== prefix) {
			const request = page.waitForResponse((response) => {
				const url = new URL(response.url())
				return (
					url.pathname === '/api/v2/drive/files' && url.searchParams.get('search') === prefix && response.ok()
				)
			})
			await field.fill(prefix)
			await request
		}
		await expect(cards(page)).toHaveCount(count)
		await expect(cards(page).filter({ hasText: prefix })).toHaveCount(count)
	}
	async function run(action, previous, count, configure) {
		await selectPage(page)
		await button(page, legacy ? previous : action).click()
		if (configure) await configure()
		await confirm(action, count).click()
		await finish(count)
		await closeResult()
	}
	for (const width of [1440, 390]) {
		const prefix = `batch-${width}-`
		const originals = ['field-a.txt', 'field-b.txt'].map((name) => fixture(prefix + name))
		const registered = []
		for (const original of originals) registered.push(await owner.upload(original))
		const names = originals.map((file) => file.name).sort()
		const ids = registered.map((file) => file.file_id).sort()
		const verify = async (categories, pinned, inTrash = false) => {
			const { total, files } = await owner.list(prefix, inTrash)
			assert.equal(total, 2)
			assert.deepEqual(files.map((item) => item.file_id).sort(), ids)
			assert.deepEqual(files.map((item) => item.file.name).sort(), names)
			assert.deepEqual(files.map((item) => item.category).sort(), categories)
			assert.ok(files.every((item) => item.pinned === pinned))
		}
		await page.setViewportSize({ width, height: 900 })
		await visit(page, '/drive')
		await filter(prefix, 2)
		await page.evaluate(() => {
			window.batchFieldsDocument = true
		})
		await selectPage(page)
		await expect(drive(page).getByText(legacy ? '2 selected' : /Selected\s+2 \/ 2/)).toBeVisible()
		await shot(page, `batch-selection-${width}`)
		if (!legacy) {
			const start = button(drive(page), 'Move to trash')
			for (const how of ['Escape', 'Cancel']) {
				await start.press('Enter')
				await expect(review).toBeVisible()
				await expect(confirm('Move to trash', 2)).toBeDisabled()
				if (how === 'Escape') await page.keyboard.press('Escape')
				else await command(page, 'Cancel').click()
				await expect(review).toHaveCount(0)
				await expect(start).toBeFocused()
				await expect(drive(page).getByText(/Selected\s+2 \/ 2/)).toBeVisible()
			}
		}
		await button(page, legacy ? 'Pin selected' : 'Pin').click()
		await confirm('Pin', 2).click()
		await finish(2)
		await closeResult()
		await verify(['', ''], true)
		await run('Set category', 'Set category', 2, () =>
			review.getByLabel(legacy ? 'Category' : 'New category', { exact: true }).fill('Research'),
		)
		await verify(['Research', 'Research'], true)
		await run('Unpin', 'Unpin selected', 2)
		await verify(['Research', 'Research'], false)
		await selectPage(page)
		await button(page, legacy ? 'Move selected to recycle bin' : 'Move to trash').click()
		await expect(confirm('Move to trash', 2)).toBeDisabled()
		await review.getByRole('checkbox').check()
		await shot(page, `batch-confirmation-${width}`)
		await confirm('Move to trash', 2).click()
		await finish(2)
		await closeResult()
		await verify(['Research', 'Research'], false, true)
		assert.equal((await owner.list(prefix)).total, 0)
		await trash(page).click()
		await filter(prefix, 2)
		await run('Restore', 'Restore selected', 2)
		await verify(['Research', 'Research'], false)
		assert.equal((await owner.list(prefix, true)).total, 0)
		for (const [index, original] of originals.entries()) {
			const download = await owner.request(`/drive/files/${registered[index].file_id}/download`)
			assert.deepEqual(await download.body(), original.buffer)
		}
		assert.equal(await page.evaluate(() => window.batchFieldsDocument), true)
		console.log(
			version,
			width,
			'batch pin, category, unpin, recycle and restore preserve names, identity, untouched fields and original bytes',
		)
	}
	const changed = await owner.upload(fixture('batch-conflict-changed.txt'))
	const unchanged = await owner.upload(fixture('batch-conflict-unchanged.txt'))
	await visit(page, '/drive')
	await filter('batch-conflict-', 2)
	await selectPage(page)
	await button(page, legacy ? 'Pin selected' : 'Pin').click()
	await expect(confirm('Pin', 2)).toBeEnabled()
	const rename = 'batch-conflict-renamed.txt'
	await owner.mutate(changed, 'edit', { name: rename, category: 'Other tab', pinned: false })
	await confirm('Pin', 2).click()
	await finish(1, 2)
	await expect(from(changed)).toContainText(
		legacy ? /file changed after selection/i : /file changed\. refresh/i,
	)
	await shot(page, 'batch-revision-conflict-390')
	await closeResult()
	const after = (await owner.list('batch-conflict-')).files
	const revised = after.find((item) => item.file_id === changed.file_id)
	assert.equal(revised.file.name, rename)
	assert.equal(revised.category, 'Other tab')
	assert.equal(revised.pinned, false)
	assert.equal(after.find((item) => item.file_id === unchanged.file_id).pinned, true)
	console.log(version, 'one stale revision preserves the concurrent edit while the other write succeeds')

	const original = fixture('batch-mixed-referenced.txt')
	const referenced = await owner.upload(original)
	const eligible = await owner.upload(fixture('batch-mixed-unused.txt'))
	const project = await owner.call('/projects', { title: 'Mixed batch inventory' }, 'POST', [200, 201])
	const task = await owner.call(
		'/projects/' + project.id + '/tasks',
		{ title: 'Protected batch attachment' },
		'POST',
		[200, 201],
	)
	await owner.call(`/drive/files/${referenced.file_id}/attach`, {
		task_id: task.id,
		revision: referenced.revision,
	})
	await filter('batch-mixed-', 2)
	await selectPage(page)
	await recycleSelection(page, 1)
	await finish(1, 2)
	const protectedRow = from(referenced)
	await expect(protectedRow).toContainText('Protected')
	if (!legacy) await expect(drive(page).locator('.bulk')).toBeHidden()
	await shot(page, 'batch-partial-recycle-390')
	if (legacy) {
		await expect(protectedRow.locator('details')).toContainText(task.title)
		await closeResult()
	} else {
		await button(protectedRow, 'Details').click()
		await expect(review.getByRole('link', { name: /Protected batch attachment/ })).toBeVisible()
		await button(review, 'Close').last().click()
	}
	await expect(row(page, referenced.file.name)).toBeVisible()
	assert.deepEqual(
		(await owner.list('batch-mixed-')).files.map((item) => item.file_id),
		[referenced.file_id],
	)
	assert.deepEqual(
		(await owner.list('batch-mixed-', true)).files.map((item) => item.file_id),
		[eligible.file_id],
	)
	const download = await owner.request(`/drive/files/${referenced.file_id}/download`)
	assert.deepEqual(await download.body(), original.buffer)
	const retained = await owner.call('/tasks/' + task.id)
	assert.ok(retained.attachments.some((item) => item.file.id === referenced.file_id))
	console.log(version, 'mixed batch recycles only the unused original and preserves the named task reference')
}

async function categories(owner) {
	const { page } = owner
	const categoryName = (index) => 'Archive shelf ' + String(index).padStart(3, '0')
	for (let index = 1; index <= 97; index++) {
		const file = await owner.upload(fixture('inventory-unit-' + index + '.txt'))
		await owner.mutate(file, 'edit', { name: file.file.name, category: categoryName(index), pinned: false })
	}
	await page.setViewportSize({ width: 320, height: 760 })
	await visit(page, '/drive')
	await expect(cards(page)).toHaveCount(60)
	const label = categoryName(97)
	const closing = button(page, 'Choose category')
	if (legacy) {
		const select = drive(page).locator('select').first()
		await expect(select.locator('option')).toHaveCount(98)
		await select.selectOption({ label })
	} else {
		await closing.click()
		await expect(modal(page).getByRole('button', { name: /^Archive shelf/ })).toHaveCount(40)
		await expect(modal(page).getByRole('button', { name: label })).toHaveCount(0)
		await shot(page, 'category-index-320')
		await page.keyboard.press('Escape')
		await expect(modal(page)).toHaveCount(0)
		await expect(closing).toBeFocused()
		await closing.press('Enter')
		const searchCategory = modal(page).getByRole('searchbox')
		await searchCategory.fill(label)
		await expect(modal(page).getByRole('button', { name: /^Archive shelf/ })).toHaveCount(1)
		await searchCategory.press('Enter')
		await expect(modal(page)).toHaveCount(0)
	}
	await expect(row(page, 'inventory-unit-97.txt')).toBeVisible()
	await expect(cards(page)).toHaveCount(1)
	await shot(page, 'category-filtered-320')
	console.log(version, 'category index finds the last shelf and narrows the Drive to its single file')
}

async function attachedTask(owner) {
	const project = await owner.call('/projects', { title: 'Field equipment records' }, 'POST', [200, 201])
	const title = 'Harbor survey photographs'
	const task = await owner.call('/projects/' + project.id + '/tasks', { title }, 'POST', [200, 201])
	const file = await owner.upload(picture)
	const original = '/drive/files/' + file.file_id
	const attachment = await owner.call(original + '/attach', { task_id: task.id, revision: file.revision })
	const taskPath = '/tasks/' + task.id
	const sharedFile = taskPath + '/attachments/' + attachment.id
	const bodyText = 'Survey findings and handover notes stay here.'
	const description = `<p>${bodyText}</p><p><img src="${origin}/api/v2${sharedFile}" alt="Harbor study photo"></p>`
	const patch = (data) =>
		owner.call(taskPath, data, 'PATCH', 200, {
			'content-type': 'application/json-patch+json',
		})
	await patch([
		{ op: 'replace', path: '/description', value: description },
		{ op: 'replace', path: '/cover_image_attachment_id', value: attachment.id },
	])
	return { project, title, task, taskPath, bodyText, attachment, sharedFile, file, original, patch }
}

async function taskcache(owner) {
	const { project, taskPath, sharedFile, bodyText, title, patch } = await attachedTask(owner)
	// Test HTTP revalidation after the final viewer closes. A visible board
	// cover would keep this same preview live across the detail transition.
	if (!legacy) await patch([{ op: 'replace', path: '/cover_image_attachment_id', value: 0 }])
	const member = await actor('reader')
	const { page } = member
	const grant = '/projects/' + project.id + '/users'
	await owner.request(grant, { username: 'reader', permission: 0 }, 'POST', [200, 201])
	const target = '/api/v2' + sharedFile + (legacy ? '' : '/preview')
	const calls = await watchHTTP(member, (url) => url === target)
	const photo = page
		.locator(legacy ? '.tiptap__task-description' : '.task-body')
		.filter({ hasText: bodyText })
		.locator('img')
	await visit(page, taskPath)
	await decoded(photo)
	await expect.poll(() => calls().some((item) => item.status === 200 && item.etag)).toBe(true)
	const first = calls().find((item) => item.status === 200 && item.etag)
	assert.match(first.cache, /private.*no-cache|no-cache.*private/)
	assert.match(first.vary, /authorization/i)
	assert.match(first.vary, /cookie/i)
	if (legacy) await visit(page, taskPath)
	else {
		// Moving to another view tears down the body and its object URL, but
		// retains the browser's HTTP cache and the current bearer.
		await button(page, 'Close').first().click()
		await expect(photo).toHaveCount(0)
		await page.getByText(title, { exact: true }).first().click()
	}
	await decoded(photo)
	await expect
		.poll(() =>
			calls()
				.filter((item) => item.status === 304)
				.map((item) => item.ifNoneMatch),
		)
		.toContain(first.etag)
	await shot(page, 'authorized-task-preview-390')
	const formerURL = await photo.getAttribute('src')
	await owner.request(grant + '/reader', undefined, 'DELETE', [200, 204])
	const forbidden = await page.evaluate(
		async ({ path, token, etag }) => {
			const response = await fetch(path, {
				headers: { Authorization: 'Bearer ' + token, 'If-None-Match': etag },
			})
			return { status: response.status, type: response.headers.get('Content-Type') }
		},
		{ path: target + (legacy ? '' : '?size=xl'), token: member.token, etag: first.etag },
	)
	assert.ok([403, 404].includes(forbidden.status))
	assert.doesNotMatch(forbidden.type, /image/)
	if (!legacy) {
		const denial = page.waitForResponse(
			(response) =>
				new URL(response.url()).pathname === '/api/v2' + taskPath && [403, 404].includes(response.status()),
		)
		// The automated browser keeps both tabs visible, including under Xvfb.
		// Dispatch the foreground event without navigating or replacing the document.
		await page.evaluate(() => window.dispatchEvent(new Event('visibilitychange')))
		await denial
	} else await visit(page, taskPath)
	await expect(photo).toHaveCount(0)
	await expect(page.getByText(bodyText, { exact: true })).toHaveCount(0)
	if (!legacy) {
		const formerImageExists = await page.evaluate(async (url) => {
			try {
				return (await fetch(url)).ok
			} catch {
				return false
			}
		}, formerURL)
		assert.equal(formerImageExists, false)
	}
	await shot(page, 'revoked-task-preview-390')
	assert.equal(member.external.size, 0)
	await member.context.close()
	console.log(
		version,
		'task body thumbnail revalidated, then its valid ETag was refused after access was revoked',
	)
}

async function storage(owner) {
	const { page } = owner
	const width = Number(process.env.DRIVE_STORAGE_WIDTH ?? 320)
	const protectedItem = await attachedTask(owner)
	const disposable = fixture('disposable-survey-copy.txt', Buffer.from('Temporary survey notes'))
	const removable = await owner.upload(disposable)
	const current = (await owner.list(picture.name)).files[0]
	const retained = legacy ? await owner.mutate(current, 'trash', { confirm: true }) : current
	const check = (name) =>
		page.getByRole('checkbox', {
			name: legacy ? 'Select ' + name : name,
			exact: true,
		})
	const review = () => button(page, legacy ? 'Review cleanup' : 'Review').click()
	const expectTrash = async (item) =>
		assert.equal((await owner.list(item.file.name, true)).files[0]?.file_id, item.file_id)
	await page.setViewportSize({ width, height: width === 320 ? 760 : 900 })
	await visit(page, '/user/settings/storage')
	await expect(page.getByRole('heading', { name: 'Storage', exact: true })).toBeVisible()
	await page.evaluate(() => {
		window.driveFlowDocument = true
	})
	await expect(check(disposable.name)).toBeEnabled()
	await shot(page, 'storage-inventory-' + width)
	if (!legacy && width <= 390) {
		const breakdown = button(page, 'Breakdown')
		await expect(breakdown).toHaveAttribute('aria-expanded', 'false')
		await breakdown.click()
		await expect(breakdown).toHaveAttribute('aria-expanded', 'true')
		await expect(page.getByText('Share of measured usage')).toBeVisible()
		await shot(page, 'storage-breakdown-' + width)
		await breakdown.click()
		await expect(page.getByText('Share of measured usage')).toBeHidden()
	}
	await check(disposable.name).focus()
	await check(disposable.name).press('Space')
	await expect(check(disposable.name)).toBeChecked()
	await check(disposable.name).press('Space')
	await expect(check(disposable.name)).not.toBeChecked()
	await check(disposable.name).press('Space')
	const expectProtectedReview = async () => {
		await expect(modal(page).getByText(/Still in use/)).toBeVisible()
		await expect(
			modal(page)
				.getByRole(legacy ? 'link' : 'button', { name: new RegExp(protectedItem.title) })
				.first(),
		).toBeVisible()
		await shot(page, 'storage-protected-review-' + width)
	}
	if (!legacy) await check(picture.name).check()
	await review()
	if (!legacy) await expectProtectedReview()
	await command(page, legacy ? 'Confirm cleanup' : 'Confirm cleanup · 1').click()
	await expect(
		modal(page).getByText(legacy ? /Processed 1 of 1 requests/ : /^Completed$/, { exact: !legacy }),
	).toBeVisible()
	await command(page, legacy ? 'Close' : 'Done')
		.last()
		.click()
	await expectTrash(removable)
	await page.getByLabel(legacy ? 'What to clean up' : 'Action', { exact: true }).selectOption('purge')
	if (legacy) await page.getByLabel('Location', { exact: true }).selectOption('trash')
	await check(disposable.name).check()
	if (legacy) await check(picture.name).check()
	await review()
	if (legacy) await expectProtectedReview()
	await command(page, legacy ? 'Continue to confirmation' : 'Review deletion · 1').click()
	const erase = command(page, legacy ? 'Delete permanently' : 'Delete permanently · 1')
	const confirmation = modal(page).getByRole('checkbox')
	const typed = modal(page).getByLabel('Type DELETE to confirm')
	await expect(erase).toBeDisabled()
	await confirmation.check()
	await typed.fill('DELETE')
	await expect(erase).toBeEnabled()
	await command(page, legacy ? 'Back to review' : 'Back').click()
	await expectTrash(removable)
	await command(page, legacy ? 'Continue to confirmation' : 'Review deletion · 1').click()
	await expect(confirmation).not.toBeChecked()
	await expect(typed).toHaveValue('')
	await expect(erase).toBeDisabled()
	await shot(page, 'storage-confirm-deletion-' + width)
	await confirmation.check()
	await typed.fill('DELETE')
	await erase.click()
	await expect(
		modal(page).getByText(legacy ? /Processed 1 of 1 requests/ : /^Completed$/, { exact: !legacy }),
	).toBeVisible()
	await expect(
		modal(page)
			.getByText(new RegExp(disposable.buffer.length + ' B'))
			.first(),
	).toBeVisible()
	await command(page, legacy ? 'Close' : 'Done')
		.last()
		.click()
	await expect(check(disposable.name)).toHaveCount(0)
	if (legacy) await expectTrash(retained)
	else {
		await expect(check(picture.name)).toHaveCount(0)
		await page.getByLabel('File scope', { exact: true }).selectOption('active')
		assert.equal((await owner.list(picture.name)).files[0]?.file_id, retained.file_id)
		assert.equal((await owner.list(picture.name, true)).total, 0)
	}
	await expect(check(picture.name)).toBeVisible()
	await owner.request('/drive/files/' + removable.file_id + '/download', undefined, 'GET', 404)
	assert.deepEqual(await (await owner.request(protectedItem.sharedFile)).body(), picture.buffer)
	assert.deepEqual(await (await owner.request(protectedItem.original + '/download')).body(), picture.buffer)
	assert.equal(await page.evaluate(() => window.driveFlowDocument), true)
	await page.setViewportSize({ width: 1440, height: 900 })
	await shot(page, 'storage-after-1440')
	await idle(page, legacy ? '[data-cy=storage-files]' : '.storage-ui')
	console.log(
		version,
		width,
		legacy
			? 'storage retains referenced trash, prevents accidental purge, and reclaims only verified bytes'
			: 'storage protects referenced originals from trash and reclaims only verified bytes',
	)
	if (!legacy && width === 320) await storageAcknowledgement(owner)
}

async function storageAcknowledgement(owner) {
	const { page } = owner
	const documents = ['batch-purge-first.txt', 'batch-purge-second.txt']
	for (const name of documents) await owner.mutate(await owner.upload(fixture(name)), 'trash')
	await visit(page, '/user/settings/storage')
	await page.getByLabel('Action', { exact: true }).selectOption('purge')
	for (const name of documents) await page.getByRole('checkbox', { name, exact: true }).check()
	const writes = []
	await page.route('**/api/v2/user/storage/cleanup/execute', async (route) => {
		const response = await route.fetch({ maxRetries: 0 })
		assert.ok(response.ok())
		writes.push(response.status())
		await route.abort('connectionreset')
	})
	await button(page, 'Review').click()
	await command(page, 'Review deletion · 2').click()
	await modal(page).getByRole('checkbox').check()
	await modal(page).getByLabel('Type DELETE to confirm').fill('DELETE')
	await command(page, 'Delete permanently · 2').click()
	await expect(modal(page).getByRole('alert')).toContainText('1 left')
	await expect(modal(page).getByRole('status')).toContainText(/0 B\s+Verified freed · Done\s+0 \/ 2/)
	await shot(page, 'storage-purge-lost-acknowledgement-1440')
	await command(page, 'Done').click()
	assert.equal(writes.length, 1)
	const remaining = await owner.list('batch-purge-', true)
	assert.equal(remaining.total, 1)
	assert.ok(documents.includes(remaining.files[0].file.name))
	console.log(
		version,
		'storage stopped after the first lost purge receipt without claiming freed space or replaying',
	)
}

async function storagechat(owner) {
	const { page } = owner
	const retained = await attachedTask(owner)
	const title = 'Conversation with a retained task photograph'
	const chat = await owner.call('/ai/conversations', { title }, 'POST', [200, 201])
	const chatPath = '/ai/conversations/' + chat.id
	await owner.request(
		chatPath + '/attachments/from-drive',
		{ file_id: retained.file.file_id },
		'POST',
		[200, 201],
	)
	await page.setViewportSize({ width: 390, height: 900 })
	await visit(page, '/user/settings/storage')
	await button(page, legacy ? 'Conversations' : 'Chats').click()
	await page.getByRole('checkbox', { name: legacy ? 'Select ' + title : title, exact: true }).check()
	await button(page, legacy ? 'Review cleanup' : 'Review').click()
	const review = modal(page)
	const explanation = legacy
		? /keeps Drive originals and images already attached to tasks/
		: /Drive originals, task attachments and connection settings stay/
	await expect(review).toContainText(explanation)
	await command(page, legacy ? 'Continue to confirmation' : 'Review deletion · 1').click()
	await expect(review).toContainText(explanation)
	const deletion = command(page, legacy ? 'Delete permanently' : 'Delete permanently · 1')
	await expect(deletion).toBeDisabled()
	await shot(page, 'storage-chat-confirmation-390')
	await review.getByRole('checkbox').check()
	await review.getByLabel('Type DELETE to confirm').fill('DELETE')
	await deletion.click()
	await expect(
		review.getByText(legacy ? /Processed 1 of 1 requests/ : /^Completed$/, { exact: !legacy }),
	).toBeVisible()
	await command(page, legacy ? 'Close' : 'Done')
		.last()
		.click()
	await owner.request(chatPath, undefined, 'GET', 404)
	assert.deepEqual(await (await owner.request(retained.sharedFile)).body(), picture.buffer)
	assert.deepEqual(await (await owner.request(retained.original + '/download')).body(), picture.buffer)
	await visit(page, retained.taskPath)
	const description = page
		.locator(legacy ? '.tiptap__task-description' : '.task-body')
		.filter({ hasText: retained.bodyText })
	if (!legacy) await description.locator('.task-image').scrollIntoViewIfNeeded()
	await decoded(description.locator('img'))
	await shot(page, 'storage-chat-retained-task-image-390')
	const editing = legacy ? description : page.locator('section.description')
	if (legacy) await editing.locator('button.done-edit').click()
	else await button(editing, 'Edit description').click()
	await editing.locator('[contenteditable=true]').fill(retained.bodyText)
	const saved = page.waitForResponse(
		(response) =>
			response.url() === origin + '/api/v2' + retained.taskPath &&
			response.request().method() === 'PATCH' &&
			response.ok(),
	)
	await button(editing, legacy ? 'Save' : 'Save description').click()
	await saved
	const final = await owner.call(retained.taskPath)
	assert.ok(final.description.includes(retained.bodyText))
	assert.doesNotMatch(final.description, /<img/)
	assert.equal(final.attachments.length, 1)
	assert.equal(final.attachments[0].file.id, retained.file.file_id)
	assert.deepEqual(await (await owner.request(retained.sharedFile)).body(), picture.buffer)
	assert.deepEqual(await (await owner.request(retained.original + '/download')).body(), picture.buffer)
	console.log(
		version,
		'chat cleanup and removal from the description both preserve the task attachment and Drive original bytes',
	)

	await owner.request('/user/settings/general', { language: 'zh-CN' }, 'PATCH', [200, 204], {
		'content-type': 'application/merge-patch+json',
	})
	await page.setViewportSize({ width: 320, height: 844 })
	await visit(page, '/user/settings/storage')
	await expect(page.getByRole('heading', { name: '存储空间', exact: true })).toBeVisible()
	if (!legacy) {
		await button(page, '筛选与排序').click()
		await expect(button(page, '筛选与排序')).toHaveAttribute('aria-expanded', 'true')
	}
	await expect(page.getByLabel('文件类型', { exact: true })).toBeVisible()
	const action = page.getByLabel(legacy ? '要进行什么清理' : '清理方式', { exact: true })
	await action.selectOption('clear_previews')
	await expect(action).toHaveValue('clear_previews')
	await shot(page, 'storage-chinese-filter-320')
	console.log(version, '320px Chinese file filter and preview cleanup action remain accessible')
}

async function lifecycle(owner) {
	const { page } = owner
	const record = await attachedTask(owner)
	const { attachment, bodyText, original, sharedFile, taskPath, title } = record
	assert.equal(attachment.file.id, record.file.file_id)
	const current = (await owner.list(picture.name)).files[0]
	const reuse = await owner.request(
		original + '/attach',
		{ task_id: record.task.id, revision: current.revision },
		'POST',
		[200, 409],
	)
	if (reuse.ok()) assert.equal((await reuse.json()).id, attachment.id)
	const attachments = (await owner.call(taskPath + '/attachments')).items
	assert.deepEqual(
		attachments.map((item) => item.file.id),
		[record.file.file_id],
	)
	const commentText = 'Attached photograph taken during the morning shift.'
	const comment = await owner.call(
		taskPath + '/comments',
		{
			comment: `<p>${commentText}</p><img src="/api/v2${sharedFile}" alt="Morning shift photo">`,
		},
		'POST',
		201,
	)
	const member = await actor('reader')
	const grant = '/projects/' + record.project.id + '/users'
	await owner.request(grant, { username: 'reader', permission: 0 }, 'POST', [200, 201])
	await member.request(original + '/download', undefined, 'GET', [403, 404])
	await member.request(original + '/usages', undefined, 'GET', [403, 404])
	assert.deepEqual(await (await member.request(sharedFile)).body(), picture.buffer)
	await visit(member.page, taskPath)
	const description = (tab) =>
		tab.locator(legacy ? '.tiptap__task-description' : '.task-body').filter({ hasText: bodyText })
	await expect(description(member.page)).toBeVisible()
	await decoded(description(member.page).locator('img'))
	await shot(member.page, 'task-reader-390')
	await owner.request(grant + '/reader', undefined, 'DELETE', [200, 204])
	await member.request(sharedFile, undefined, 'GET', [403, 404])
	await visit(member.page, taskPath)
	await expect(member.page.getByText(bodyText, { exact: true })).toHaveCount(0)
	await expect(member.page.getByText(picture.name, { exact: true })).toHaveCount(0)
	await shot(member.page, 'task-access-revoked-390')
	await member.context.close()

	await visit(page, '/drive')
	const driveRow = row(page, picture.name)
	await expect(driveRow).toBeVisible()
	if (legacy) await button(driveRow, 'Details and usages').click()
	else await driveRow.click()
	const inspector = modal(page)
	const user = await owner.call('/user')
	const ownName = user.name || user.username
	if (legacy) await expect(inspector.locator('.drive-detail-owner')).toHaveText(ownName)
	else await expect(inspector.getByText('Owner · ' + ownName, { exact: true })).toBeVisible()
	await shot(page, 'drive-original-and-task-reference-390')
	await page.evaluate(() => {
		window.driveFlowDocument = true
	})
	const taskReference = inspector.getByRole('link', { name: new RegExp(title) }).first()
	if (legacy) await taskReference.click()
	else {
		await expect(button(inspector, 'Move to trash')).toBeDisabled()
		await expect(taskReference).toHaveAttribute('href', taskPath + '#file-' + record.file.file_id)
		await taskReference.tap()
	}
	await expect(page).toHaveURL(new RegExp('(?:' + taskPath + '|[?&]task=' + record.task.id + ')(?:[?#&]|$)'))
	assert.equal(await page.evaluate(() => window.driveFlowDocument), true)
	await expect(description(page)).toBeVisible()
	if (!legacy) await description(page).locator('.task-image').scrollIntoViewIfNeeded()
	await decoded(description(page).locator('img'))
	const removeCover = legacy ? 'Remove cover' : 'Clear cover ' + picture.name
	const useCover = legacy ? 'Make cover' : 'Set cover ' + picture.name
	await button(page, removeCover).click()
	await expect(button(page, useCover)).toBeEnabled()
	await expect(description(page).locator('img')).toHaveCount(1)
	await button(page, useCover).click()
	await expect(button(page, removeCover)).toBeEnabled()
	const before = await owner.call(taskPath)
	assert.equal(before.cover_image_attachment_id, attachment.id)
	if (legacy) {
		// The relay origin lets the old frontend render the saved image. Use
		// the local attachment path for the server under its configured origin.
		await record.patch([
			{
				op: 'replace',
				path: '/description',
				value: before.description.replace(origin + '/api/v2', '/api/v2'),
			},
		])
	}
	const detachAction = legacy
		? page.locator('.attachment-actions [aria-label="Delete this attachment"]')
		: button(page, 'Detach ' + picture.name)
	await detachAction.click()
	await command(page, legacy ? 'Do it!' : 'Detach').click()
	await expect(description(page).locator('img')).toHaveCount(0)
	await expect(description(page)).toContainText(bodyText)
	const after = await owner.call(taskPath)
	assert.equal(after.cover_image_attachment_id, 0)
	assert.equal(after.attachments?.length ?? 0, 0)
	assert.match(after.description, new RegExp(bodyText.slice(0, 20)))
	assert.doesNotMatch(after.description, /<img/)
	const retainedComment = await owner.call(taskPath + '/comments/' + comment.id)
	assert.ok(retainedComment.comment.includes(commentText))
	assert.doesNotMatch(retainedComment.comment, /<img/)
	await owner.request(sharedFile, undefined, 'GET', 404)
	assert.deepEqual(await (await owner.request(original + '/download')).body(), picture.buffer)
	await shot(page, 'task-original-kept-after-detach-390')
	console.log(
		version,
		'task reader loses bytes after permission revoke; removing cover and then attachment keeps original and text',
	)
}

async function trashFocus() {
	for (const [width, height] of [
		[1440, 850],
		[390, 844],
	]) {
		const owner = await actor(`drive-parity-trash-${width}`, width, height)
		const { page, context } = owner
		async function activate(item) {
			await expect(item).toBeEnabled()
			await (width === 390 ? item.tap() : item.press('Enter'))
		}
		const bin = trash(page)
		const panel = drive(page)
		const clear = button(panel, 'Clear filters')
		const writes = []
		page.on('request', (request) => {
			const file = new URL(request.url()).pathname.match(/^\/api\/v2\/drive\/files\/(\d+)$/)
			if (file && request.method() === 'PATCH') {
				const body = request.postDataJSON()
				writes.push({ id: Number(file[1]), action: body.action, name: body.confirm_name })
			}
		})
		const seed = async (label) => owner.mutate(await owner.upload(fixture(`${label}-${width}.txt`)), 'trash')
		const files = async (inTrash) => (await owner.list('', inTrash)).files.map((item) => item.file_id)
		async function openBin() {
			await visit(page, '/drive')
			await activate(bin)
		}
		async function purge(item) {
			const name = item.file.name
			await activate(legacy ? button(row(page, name), 'Details and usages') : button(panel, name))
			await activate(command(page, 'Delete permanently'))
			const field = modal(page).getByRole('textbox', { name: /Type the full file name/ })
			const confirm = command(page, legacy ? 'Delete permanently' : 'Confirm permanent deletion')
			await expect(confirm).toBeDisabled()
			await field.fill(name)
			await activate(confirm)
			await expect(modal(page)).toHaveCount(0)
			await expect(row(page, name)).toHaveCount(0)
			await owner.request(`/drive/files/${item.file_id}/download`, undefined, 'GET', [403, 404])
			assert.deepEqual(writes.splice(0), [{ id: item.file_id, action: 'purge', name }])
		}
		async function emptyBin(label) {
			const name = legacy ? 'The recycle bin is empty.' : 'Trash is empty'
			await expect(panel.getByText(name, { exact: true })).toBeVisible()
			assert.deepEqual(await files(true), [])
			if (legacy) await expect(panel.locator('.drive-summary')).toBeFocused()
			else {
				await expect(bin).toBeFocused()
				await expect(bin).toHaveAccessibleDescription(name)
			}
			await shot(page, `trash-${label}-focus-${width}`)
			await page.keyboard.press('Tab')
			await expect(panel.locator(':focus')).toHaveCount(1)
		}
		async function delayRead(matcher, operation) {
			const release = signal()
			const resumed = signal()
			let refreshing = false
			const delay = async (route) => {
				if (refreshing) return route.continue()
				refreshing = true
				await release.promise
				try {
					await route.continue()
					resumed.notify()
				} catch (error) {
					resumed.notify(error)
				}
			}
			await page.route(matcher, delay)
			try {
				await operation(() => expect.poll(() => refreshing).toBe(true))
			} finally {
				release.notify()
				const error = refreshing ? await resumed.promise : undefined
				await page.unroute(matcher, delay)
				if (error) throw error
			}
		}
		const trashList = (url) =>
			url.pathname === '/api/v2/drive/files' && url.searchParams.get('trash') === 'true'
		async function batchRestore(items) {
			await activate(button(panel, 'Select'))
			for (const item of items) await activate(button(panel, item.file.name))
			await activate(button(panel, 'Restore'))
			await delayRead(trashList, async (waitForRead) => {
				await activate(command(page, 'Confirm Restore · 2'))
				await expect(modal(page).getByRole('status')).toContainText('Done 2 / 2')
				await waitForRead()
				await activate(command(page, 'Done'))
				await expect(modal(page)).toHaveCount(0)
			})
			assert.deepEqual(
				writes.splice(0).sort((a, b) => a.id - b.id),
				items.map((item) => ({ id: item.file_id, action: 'restore', name: '' })),
			)
			const inDrive = await files(false)
			for (const item of items) assert.ok(inDrive.includes(item.file_id))
		}
		async function onlyOnSecondPage() {
			await visit(page, '/drive?show=trash&page=2')
			await expect(cards(page)).toHaveCount(1)
			const id = Number(await cards(page).first().getAttribute('data-file'))
			const name = await cards(page).first().getAttribute('aria-label')
			return { file_id: id, file: { name } }
		}
		try {
			assert.deepEqual(await files(true), [])
			const last = await seed('only-recycled')
			await openBin()
			await purge(last)
			await emptyBin('last')
			if (!legacy) {
				const remaining = await seed('remaining')
				const unfiltered = await seed('unfiltered')
				const filtered = await seed('filtered-only')
				await openBin()
				await purge(unfiltered)
				await expect(cards(page)).toHaveCount(2)
				await expect(cards(page).first()).toBeFocused()
				await search(page).fill(filtered.file.name)
				await expect(cards(page)).toHaveCount(1)
				await purge(filtered)
				await expect(panel.getByRole('heading', { name: 'No results', exact: true })).toBeVisible()
				await expect(clear).toBeFocused()
				await expect(clear).toHaveAccessibleDescription('No results')
				await shot(page, `trash-filter-focus-${width}`)
				assert.deepEqual(await files(true), [remaining.file_id])
				await activate(clear)
				await expect(row(page, remaining.file.name)).toBeVisible()
				await expect(bin).toBeFocused()
				const a = await seed('restore-a')
				const b = await seed('restore-b')
				await openBin()
				await batchRestore([a, b])
				await expect(cards(page)).toHaveCount(1)
				await expect(row(page, remaining.file.name)).toBeFocused()
				const c = await seed('restore-last')
				await openBin()
				await batchRestore([remaining, c])
				await emptyBin('batch')
				if (width === 1440) {
					for (let index = 1; index <= 61; index++) await seed(`paged-${index}`)
					await purge(await onlyOnSecondPage())
					await expect(page).toHaveURL(origin + '/drive?show=trash')
					await expect(cards(page)).toHaveCount(60)
					await expect(cards(page).first()).toBeFocused()
					await shot(page, `trash-page-correction-focus-${width}`)

					await seed('paged-extra')
					const next = await onlyOnSecondPage()
					await delayRead(
						(url) => trashList(url) && url.searchParams.get('page') === '1',
						async (waitForRead) => {
							await purge(next)
							await waitForRead()
							await search(page).click()
						},
					)
					await expect(page).toHaveURL(origin + '/drive?show=trash')
					await expect(cards(page)).toHaveCount(60)
					await expect(search(page)).toBeFocused()
				}
			}
			assert.deepEqual(owner.errors, [])
			assert.equal(owner.external.size, 0)
			console.log(version, width, 'Trash focus continued inside Drive after file removal')
		} finally {
			await context.close()
		}
	}
}

function signal() {
	let notify
	const promise = new Promise((resolve) => {
		notify = resolve
	})
	return { promise, notify }
}

async function batchReadback(owner) {
	const { page } = owner
	const first = fixture('shared-task-survey.txt')
	const second = fixture('private-survey-notes.txt')
	const attached = await owner.upload(first)
	const unused = await owner.upload(second)
	const original = '/drive/files/' + attached.file_id
	const project = await owner.call('/projects', { title: 'Survey team' }, 'POST', 201)
	const members = `/projects/${project.id}/users`
	const task = await owner.call(`/projects/${project.id}/tasks`, { title: 'Survey report' }, 'POST', 201)
	const attachment = await owner.call(
		original + '/attach',
		{ task_id: task.id, revision: attached.revision },
		'POST',
		[200, 201],
	)
	const projectFile = `/tasks/${task.id}/attachments/${attachment.id}`
	const member = await actor('reader')
	const review = modal(page)
	const finished = (done, total = done) =>
		legacy
			? review.locator('.drive-batch-review[data-stage=results]')
			: review.getByRole('status').filter({ hasText: `Done ${done} / ${total}` })
	const close = () =>
		command(page, legacy ? 'Close' : 'Done')
			.last()
			.click()
	const current = (file) => owner.list(file.name).then(({ files }) => files[0])
	const release = signal()
	const writes = []
	let hold = false
	try {
		await owner.request(members, { username: 'reader', permission: 0 }, 'POST', [200, 201])
		assert.deepEqual(await (await member.request(projectFile)).body(), first.buffer)
		await member.request(original + '/download', undefined, 'GET', [403, 404])
		await member.request(original + '/usages', undefined, 'GET', [403, 404])
		const privateRecord = await current(first)
		await member.request(
			original,
			{
				action: 'edit',
				name: first.name,
				category: 'Member must not change this original',
				pinned: privateRecord.pinned,
				revision: privateRecord.revision,
			},
			'PATCH',
			[403, 404],
		)
		await visit(member.page, '/drive')
		await expect(search(member.page)).toBeVisible()
		assert.equal((await member.list(first.name)).total, 0)
		assert.equal((await member.list(second.name)).total, 0)
		await expect(row(member.page, first.name)).toHaveCount(0)
		await expect(row(member.page, second.name)).toHaveCount(0)
		await visit(page, '/drive')
		await expect(cards(page)).toHaveCount(2)
		await page.evaluate(() => (window.driveBatchReadback = true))
		await page.route('**/api/v2/drive/files*', async (route) => {
			const request = route.request()
			if (!hold || request.method() !== 'GET') return route.continue()
			await release.promise
			await route.continue().catch(() => undefined)
		})
		page.on('response', (response) => {
			const match = /^\/api\/v2\/drive\/files\/(\d+)$/.exec(new URL(response.url()).pathname)
			if (match && response.request().method() === 'PATCH') writes.push([Number(match[1]), response.status()])
		})
		await selectPage(page)
		await button(page, 'Set category').click()
		await review.getByLabel(legacy ? 'Category' : 'New category', { exact: true }).fill('Field archive')
		const refresh = page.waitForRequest(
			(request) => request.method() === 'GET' && new URL(request.url()).pathname === '/api/v2/drive/files',
		)
		hold = true
		await command(page, legacy ? 'Apply to eligible files' : 'Confirm Set category · 2').click()
		await refresh
		for (const [file, uploaded] of [
			[first, attached],
			[second, unused],
		]) {
			const record = await current(file)
			assert.equal(record.file_id, uploaded.file_id)
			assert.equal(record.category, 'Field archive')
			assert.deepEqual(
				await (await owner.request(`/drive/files/${uploaded.file_id}/download`)).body(),
				file.buffer,
			)
		}
		assert.deepEqual(await (await member.request(projectFile)).body(), first.buffer)
		await owner.request(members + '/reader', undefined, 'DELETE', [200, 204])
		await member.request(projectFile, undefined, 'GET', [403, 404])
		if (legacy) {
			await expect(review.locator('.drive-batch-review[data-stage=running]')).toBeVisible()
			await shot(page, '390-category-written-waiting-for-directory')
			release.notify()
		} else {
			try {
				await expect(finished(2)).toBeVisible({ timeout: 3500 })
			} catch (error) {
				await shot(page, '390-category-written-waiting-for-directory')
				throw error
			}
			await shot(page, '390-category-results-before-directory')
		}
		await expect(finished(2)).toBeVisible()
		await close()
		await expect(review).toHaveCount(0)
		assert.equal(await page.evaluate(() => window.driveBatchReadback), true)
		if (!legacy) {
			await button(page, 'Select').tap()
			await expect(button(page, 'Select page')).toBeDisabled()
			await button(page, 'Cancel').tap()
		}
		hold = false
		release.notify()
		assert.deepEqual(
			writes.toSorted(([a], [b]) => a - b),
			[
				[attached.file_id, 200],
				[unused.file_id, 200],
			],
		)
		await expect(row(page, first.name)).toBeVisible()
		let unverified = 0
		await page.route('**/api/v2' + original + '/usages', (route) => {
			assert.equal(route.request().method(), 'GET')
			unverified++
			return route.fulfill({ status: 503, contentType: 'text/html', body: 'Lab reference check unavailable' })
		})
		await selectPage(page)
		await recycleSelection(page, 1)
		await expect(finished(1, 2)).toBeVisible()
		const protectedRow = review.locator('li').filter({ hasText: first.name })
		await expect(protectedRow).toContainText(
			legacy ? 'Its usages could not be verified' : 'Could not check references',
		)
		await expect(protectedRow).not.toContainText(task.title)
		await shot(page, '390-reference-outage-protects-original')
		await close()
		assert.equal(unverified, 1)
		assert.equal((await current(first)).file_id, attached.file_id)
		assert.equal((await owner.list(second.name, true)).files[0].file_id, unused.file_id)
		assert.deepEqual(writes.slice(2), [[unused.file_id, 200]])
		assert.deepEqual(await (await owner.request(original + '/download')).body(), first.buffer)
		assert.deepEqual(await (await owner.request(projectFile)).body(), first.buffer)
		console.log(
			version,
			'390 batch category wrote each original once; shared bytes revoke; 503 usage skips one original and the verified unused file alone enters Trash',
		)
	} finally {
		release.notify()
		await member.context.close()
	}
}

async function uploadNavigation(owner) {
	const { page } = owner
	const upcoming = page.locator('a[href="/tasks/by/upcoming"]').first()
	const stop = command(page, 'Stop upload')
	const done = command(page, 'Done')
	const warning = page.getByRole('dialog', { name: 'Uploads are still running' })
	const pending = signal()
	const releasePending = signal()
	const committed = signal()
	const releaseCommitted = signal()
	const refreshStarted = signal()
	const releaseRefresh = signal()
	const normal = 'upload-continue-before-leaving.txt'
	const cancelled = 'upload-first-file-already-committed.txt'
	const unsent = 'upload-second-file-must-not-start.txt'
	const written = []
	let holdList = false
	await page.setViewportSize({ width: 1440, height: 900 })
	await visit(page, '/drive')
	await page.route('**/api/v2/drive/files*', async (route) => {
		const request = route.request()
		if (request.method() === 'GET' && holdList) {
			refreshStarted.notify()
			await releaseRefresh.promise
		}
		if (request.method() !== 'POST') return route.continue()
		const name = [normal, cancelled, unsent].find((item) => request.postDataBuffer()?.includes(item))
		assert.ok(name)
		written.push(name)
		if (name === normal) {
			pending.notify()
			await releasePending.promise
		} else if (name === cancelled) {
			const response = await route.fetch({ maxRetries: 0 })
			assert.equal(response.status(), 200)
			committed.notify()
			await releaseCommitted.promise
			await route.abort('aborted').catch(() => undefined)
			return
		}
		await route.continue()
	})
	const start = async (...names) => {
		await drive(page)
			.locator('input[type=file]')
			.setInputFiles(names.map((name) => fixture(name)))
		if (!legacy) await command(page, 'Start upload').click()
	}
	try {
		await start(normal)
		await pending.promise
		assert.equal((await owner.list(normal)).total, 0)
		if (legacy) {
			await upcoming.click()
			await expect(warning).toBeVisible()
			const keep = button(warning, 'Keep uploading')
			await expect(keep).toBeFocused()
			await keep.click()
		} else {
			await expect(stop).toBeEnabled()
			const target = await upcoming.boundingBox()
			assert.ok(target)
			await page.mouse.click(target.x + target.width / 2, target.y + target.height / 2)
			await page.keyboard.press('Escape')
			await expect(stop).toBeEnabled()
			assert.equal(await page.evaluate(() => !!document.activeElement?.closest('dialog[open]')), true)
		}
		await expect(page).toHaveURL(origin + '/drive')
		await shot(page, '1440-upload-kept-before-releasing')
		releasePending.notify()
		if (legacy) {
			await expect(page.locator('.drive-upload-status')).toContainText('Uploaded 1 of 1 files')
		} else {
			await expect(modal(page).getByRole('status')).toContainText('Uploaded 1 / 1')
			await done.click()
		}
		await expect(row(page, normal)).toBeVisible()
		assert.equal((await owner.list(normal)).total, 1)
		await upcoming.click()
		await expect(page).toHaveURL(origin + '/tasks/by/upcoming')
		await visit(page, '/drive')

		await start(cancelled, unsent)
		await committed.promise
		assert.equal((await owner.list(cancelled)).total, 1)
		if (legacy) {
			await upcoming.click()
			await expect(warning).toBeVisible()
			await button(warning, 'Leave and cancel uploads').click()
		} else {
			holdList = true
			await stop.click()
			await refreshStarted.promise
			try {
				await expect(done).toBeEnabled({ timeout: 3500 })
			} catch (error) {
				await shot(page, '1440-stopped-waiting-for-directory')
				throw error
			}
			await expect(modal(page).getByRole('status')).toContainText('Remaining uploads stopped.')
			await expect(modal(page)).toContainText('No reliable receipt')
			await shot(page, '1440-upload-stopped-without-waiting-for-directory')
			await done.click()
			await upcoming.click()
		}
		await expect(page).toHaveURL(origin + '/tasks/by/upcoming')
		assert.deepEqual(written, [normal, cancelled])
		assert.equal((await owner.list(cancelled)).total, 1)
		assert.equal((await owner.list(unsent)).total, 0)
		console.log(version, 'kept a pending upload, stopped an in-flight batch, and left Drive without replay')
	} finally {
		releasePending.notify()
		releaseCommitted.notify()
		releaseRefresh.notify()
	}
}

async function network(owner) {
	const { page } = owner
	const prepared = await owner.upload(fixture('batch-acknowledgement.txt'))
	await visit(page, '/drive')
	await expect(row(page, prepared.file.name)).toBeVisible()
	let lostWrites = 0
	await page.route('**/api/v2/drive/files/' + prepared.file_id, async (route) => {
		if (route.request().method() !== 'PATCH') return route.continue()
		lostWrites++
		const response = await route.fetch({ maxRetries: 0 })
		assert.equal(response.status(), 200)
		await route.abort('connectionreset')
	})
	await selectPage(page)
	await button(page, legacy ? 'Pin selected' : 'Pin').click()
	await command(page, legacy ? 'Apply to eligible files' : 'Confirm Pin · 1').click()
	await expect(
		modal(page).getByText(legacy ? 'Result unknown' : 'Unconfirmed', { exact: true }),
	).toBeVisible()
	await shot(page, 'batch-lost-acknowledgement-390')
	await command(page, legacy ? 'Close' : 'Done')
		.last()
		.click()
	assert.equal(lostWrites, 1)
	assert.equal((await owner.list(prepared.file.name)).files[0].pinned, true)
	console.log(version, 'lost batch acknowledgement recorded unknown; the write ran once')

	await page.setViewportSize({ width: 1440, height: 900 })
	await visit(page, '/drive')
	if (!legacy) {
		// In-app navigation creates the history entry the guarded browser back will encounter.
		await button(page, 'Storage').click()
		await page.locator('a[href="/drive"]:visible').first().click()
		await expect(page).toHaveURL(origin + '/drive')
	}
	const arrived = signal()
	const release = signal()
	let uploadWrites = 0
	const one = 'upload-acknowledgement.txt'
	const other = 'upload-retry-only.txt'
	let retryWrites = 0
	await page.route('**/api/v2/drive/files', async (route) => {
		const request = route.request()
		if (request.method() !== 'POST') return route.continue()
		const body = request.postDataBuffer()
		if (body?.includes(other) && retryWrites++ === 0)
			return route.fulfill({ status: 413, contentType: 'application/problem+json', body: '{}' })
		if (!body?.includes(one)) return route.continue()
		uploadWrites++
		const response = await route.fetch({ maxRetries: 0 })
		assert.equal(response.status(), 200)
		arrived.notify()
		await release.promise
		await route.abort('connectionreset')
	})
	try {
		await drive(page)
			.locator('input[type=file]')
			.setInputFiles(legacy ? [fixture(one)] : [fixture(one), fixture(other)])
		if (!legacy) await command(page, 'Start upload').click()
		await arrived.promise
		if (legacy) {
			await page.getByRole('link', { name: 'Upcoming', exact: true }).first().click()
			const warning = page.getByRole('dialog', { name: 'Uploads are still running' })
			await expect(warning).toBeVisible()
			await button(warning, 'Keep uploading').click()
		} else {
			const warning = page.waitForEvent('dialog', { timeout: 5000 })
			await page.evaluate(() => {
				setTimeout(() => history.back(), 0)
			})
			const dialog = await warning
			assert.match(dialog.message(), /check Drive for the current file/)
			await dialog.dismiss()
			await expect(page).toHaveURL(origin + '/drive')
		}
		release.notify()
		if (legacy) {
			await expect(page.locator('.drive-upload-failed')).toContainText(one)
		} else {
			await expect(modal(page)).toContainText('No reliable receipt')
			await expect(modal(page)).toContainText(other)
			await shot(page, 'upload-lost-acknowledgement-1440')
			await command(page, 'Retry files not uploaded').click()
			await expect(modal(page).getByRole('status')).toContainText('Confirmed uploads 1 / 2')
			await command(page, 'Done').click()
			assert.equal(retryWrites, 2)
			assert.equal((await owner.list(other)).total, 1)
		}
		assert.equal(uploadWrites, 1)
		assert.equal((await owner.list(one)).total, 1)
		console.log(
			version,
			'left upload on Drive when requested; lost upload acknowledgement persisted a single copy',
		)
	} finally {
		release.notify()
	}
}

async function bulknetwork(owner) {
	const { page, context } = owner
	const prefix = 'Weather archive report '
	const files = []
	for (let i = 0; i < 61; i++) {
		files.push(await owner.upload(fixture(prefix + String(i).padStart(2, '0') + '.txt')))
	}
	await visit(page, '/drive')
	const searched = page.waitForResponse(
		(response) => new URL(response.url()).searchParams.get('search') === prefix.trim() && response.ok(),
	)
	await search(page).fill(prefix.trim())
	await searched
	await expect(cards(page)).toHaveCount(60)
	const outside = files[0]
	const lost = files[60]
	const rejected = files[59]
	const revised = files[58]
	await expect(row(page, outside.file.name)).toHaveCount(0)
	await selectPage(page)
	await expect(drive(page).getByText(legacy ? '60 selected' : /Selected\s+60 \/ 60/)).toBeVisible()
	await button(page, legacy ? 'Move selected to recycle bin' : 'Move to trash').click()
	const confirm = (count) =>
		command(page, legacy ? 'Apply to eligible files' : 'Confirm Move to trash · ' + count)
	const review = modal(page)
	const selected = review.locator(legacy ? '.drive-batch-review__files > li' : 'ul > li')
	await expect(selected).toHaveCount(60)
	await expect(confirm(60)).toBeDisabled()
	await review.getByRole('checkbox').check()
	await expect(confirm(60)).toBeEnabled()
	await shot(page, 'bulk-60-confirmation-390')
	const renamed = prefix + '58 revised.txt'
	await owner.mutate(revised, 'edit', { name: renamed, category: 'Concurrent archive label', pinned: false })
	const attempts = new Map()
	await page.route('**/api/v2/drive/files/*', async (route) => {
		const request = route.request()
		if (request.method() !== 'PATCH') return route.continue()
		const id = Number(new URL(request.url()).pathname.split('/').at(-1))
		attempts.set(id, (attempts.get(id) ?? 0) + 1)
		if (attempts.get(id) !== 1) return route.continue()
		if (id === rejected.file_id) {
			return route.fulfill({ status: 429, contentType: 'application/json', body: '{}' })
		}
		if (id === lost.file_id) {
			const response = await route.fetch({ maxRetries: 0 })
			assert.equal(response.status(), 200)
			return route.abort('connectionreset')
		}
		return route.continue()
	})
	await page.evaluate(() => (window.driveBulkDocument = true))
	const cdp = await context.newCDPSession(page)
	await cdp.send('Network.emulateNetworkConditions', {
		offline: false,
		latency: 70,
		downloadThroughput: 96_000,
		uploadThroughput: 48_000,
	})
	const started = performance.now()
	await confirm(60).click()
	await expect(review.getByRole('status').filter({ hasText: legacy ? /^Processed/ : /^Done/ })).toContainText(
		legacy ? 'Processed 60 of 60 files · 57 completed' : 'Done 57 / 60',
		{ timeout: 36_000 },
	)
	assert.equal(attempts.size, 60)
	assert.ok([...attempts.values()].every((count) => count === 1))
	await expect(selected.filter({ hasText: lost.file.name })).toContainText(
		legacy ? 'Result unknown' : 'Unconfirmed',
	)
	await expect(selected.filter({ hasText: revised.file.name })).toContainText(/file changed/i)
	await shot(page, 'bulk-60-results-390')
	const elapsed = Math.round(performance.now() - started)
	await command(page, legacy ? 'Close' : 'Done')
		.last()
		.click()
	await expect(cards(page)).toHaveCount(3)
	await expect(row(page, lost.file.name)).toHaveCount(0)
	await expect(row(page, outside.file.name)).toBeVisible()
	await expect(row(page, rejected.file.name)).toBeVisible()
	await expect(row(page, renamed)).toBeVisible()
	const locate = (name) => {
		const record = row(page, name)
		return legacy ? record.locator('.drive-preview') : record
	}
	const enter = button(page, legacy ? 'Select files' : 'Select')
	if (await enter.isVisible()) await enter.click()
	await locate(rejected.file.name).click()
	await locate(renamed).click()
	await recycleSelection(page, 2)
	await expect(review.getByRole('status').filter({ hasText: legacy ? /^Processed/ : /^Done/ })).toContainText(
		legacy ? '2 completed' : 'Done 2 / 2',
	)
	await command(page, legacy ? 'Close' : 'Done')
		.last()
		.click()
	await expect(cards(page)).toHaveCount(1)
	await shot(page, 'bulk-retried-two-remaining-390')
	assert.equal(await page.evaluate(() => window.driveBulkDocument), true)
	assert.equal(attempts.get(outside.file_id), undefined)
	assert.equal(attempts.get(lost.file_id), 1)
	assert.equal(attempts.get(rejected.file_id), 2)
	assert.equal(attempts.get(revised.file_id), 2)
	const bin = await owner.call(
		'/drive/files?' + new URLSearchParams({ search: prefix.trim(), trash: 'true', per_page: '60' }),
	)
	assert.equal(bin.total, 60)
	assert.equal(new Set(bin.files.map((file) => file.file_id)).size, 60)
	assert.equal(
		bin.files.find((file) => file.file_id === revised.file_id).category,
		'Concurrent archive label',
	)
	console.log(
		version,
		'60-file batch completed in',
		elapsed,
		'ms, explicit retry wrote only two remaining files',
	)
}

const scenarios = {
	library: (owner) => driveLibrary({ owner, actor, button, row, shot, visit, expect, fixture, picture, drive, attachedTask, modal, engine }),
	cache,
	taskcache,
	browser: browse,
	batch,
	batchfields,
	batchread: batchReadback,
	categories,
	lifecycle: async (owner) => {
		await lifecycle(owner)
		await trashFocus()
	},
	trashfocus: trashFocus,
	storage,
	storagechat,
	network,
	uploadnav: uploadNavigation,
	bulknetwork,
	surfaces: (owner) => driveSurfaces({ owner, actor, button, row, shot, visit, expect, legacy }),
	referencechain: (owner) =>
		driveReferenceChain({ owner, actor, button, row, shot, visit, expect, legacy, picture }),
	ownership: (owner) => driveOwnership({ owner, actor, button, row, shot, visit, expect, legacy }),
	ownershipretry: (owner) =>
		driveOwnership({ owner, actor, button, row, shot, visit, expect, legacy, retryCatalog: true }),
	uploadbatch: (owner) =>
		uploadBatch({ owner, actor, button, row, shot, visit, expect, legacy, fixture, picture }),
}
try {
	const owner = await actor('mapper')
	await scenarios[suite](owner)
	assert.deepEqual(owner.errors, [])
	assert.equal(owner.external.size, 0)
	await owner.context.close()
} finally {
	await browser.close()
}
