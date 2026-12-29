import assert from 'node:assert/strict'
import { existsSync, lstatSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { chromium, expect } from '@playwright/test'

const {
	site,
	proxy,
	password,
	output,
	widths,
	cases,
	grouped,
	fixture_files: fixtureFiles,
} = JSON.parse(readFileSync(0, 'utf8'))
assert.match(site, /^http:\/\/127\.0\.0\.1:\d+$/)
assert.ok(Number.isInteger(proxy) && password)
const browser = await chromium.launch({
	args: [
		'--disable-background-networking',
		'--disable-component-update',
		'--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1',
		`--proxy-server=http://127.0.0.1:${proxy}`,
		'--proxy-bypass-list=127.0.0.1',
	],
})
// Two synthetic, two-color PNGs. The different pixels expose cross-account reuse
// even if a stale image is bound to the correct new file row.
const blue = Buffer.from(
	'iVBORw0KGgoAAAANSUhEUgAAABgAAAAYCAIAAABvFaqvAAAAJklEQVR4nGMQ9dhNFcQwatCoQaMG4TUo68oNqqBRg0YNGjUILwIAGcST7lVBTLoAAAAASUVORK5CYII=',
	'base64',
)
const orange = Buffer.from(
	'iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAIAAAD8GO2jAAAAMElEQVR4nGO45ChKU8QwasGoBaMWjFowasGQsOD/qSiaolELRi0YtWDUglELhoQFAH4glltTIuxhAAAAAElFTkSuQmCC',
	'base64',
)
const checks = expect.configure({ timeout: 10_000 })
const drive = (page) => page.locator('.browser.drive-ui')
const btn = (root, name) => root.getByRole('button', { name, exact: true })
const card = (page, file) => drive(page).locator(`button.record[data-file="${file.file_id}"]`)
const activeDialog = (page) => page.locator('dialog[open]').last()
const searchPath = (name, trash = false) =>
	'/drive?' + new URLSearchParams({ search: name, ...(trash ? { show: 'trash' } : {}) })
const photoPath = (file) => `/api/v2/drive/files/${file.file_id}/preview`
const batchPath = '/api/v2/drive/previews'
const idsFor = (url) => (url.searchParams.get('ids') ?? '').split(',').map(Number)
function askedFor(request, file) {
	const url = new URL(request.url())
	return (
		url.pathname === photoPath(file) || (url.pathname === batchPath && idsFor(url).includes(file.file_id))
	)
}
const foreignTraffic = (target) => {
	const url = new URL(target)
	return !['blob:', 'data:'].includes(url.protocol) && url.origin !== site
}

async function actor(username, width) {
	const context = await browser.newContext({
		baseURL: site,
		locale: 'en-US',
		viewport: { width, height: 844 },
		isMobile: width < 600,
		hasTouch: width < 600,
		reducedMotion: 'reduce',
		serviceWorkers: 'block',
	})
	await context.addInitScript((origin) => {
		if (location.origin === origin) localStorage.setItem('astering.ui.drive-layout', 'list')
	}, site)
	const api = context.request
	const login = await api.post('/api/v2/login', { data: { username, password } })
	assert.equal(login.status(), 200)
	const { token } = await login.json()
	assert.ok(token)
	const unexpected = []
	// Keep only hashed asset filenames and transport codes. Application
	// requests, query strings and credentials never enter the results file.
	const modules = []
	function reportModule(request, status) {
		const url = new URL(request.url())
		if (url.origin !== site || !/\/[\w.-]+\.(?:m?js|css)$/.test(url.pathname)) return
		modules.push({ file: url.pathname.split('/').pop(), status })
	}
	context.on('requestfailed', (request) => {
		const code = request.failure()?.errorText.match(/ERR_[A-Z_]+/)?.[0]
		reportModule(request, code ?? 'failed')
	})
	context.on('response', (response) => {
		if (!response.ok()) reportModule(response.request(), response.status())
	})
	context.on('request', (value) => {
		if (foreignTraffic(value.url())) unexpected.push(new URL(value.url()).protocol)
	})
	context.on('page', (page) => page.on('pageerror', (error) => unexpected.push(error.name)))
	const response = async (path, method, data, statuses = [200], headers = {}) => {
		const result = await api.fetch('/api/v2' + path, {
			method,
			data,
			headers: { Authorization: 'Bearer ' + token, ...headers },
			maxRedirects: 0,
		})
		assert.ok(statuses.includes(result.status()), `${method} ${path} returned ${result.status()}`)
		return result
	}
	await response('/user/settings/general', 'PATCH', { language: 'en' }, [200, 204, 304], {
		'content-type': 'application/merge-patch+json',
	})
	return {
		context,
		modules,
		response,
		assertQuiet: () => assert.deepEqual(unexpected, []),
		json: async (...args) => (await response(...args)).json(),
		async upload(name, buffer = blue) {
			const reply = await api.post('/api/v2/drive/files', {
				headers: { Authorization: 'Bearer ' + token },
				multipart: {
					file: { name, mimeType: 'image/png', buffer },
				},
			})
			assert.equal(reply.status(), 200)
			return reply.json()
		},
	}
}

async function visit(page, path) {
	try {
		await page.goto(site + path, { waitUntil: 'domcontentloaded' })
	} catch (error) {
		if (!error.message.includes('ERR_NETWORK_CHANGED')) throw error
		await page.goto(site + path, { waitUntil: 'domcontentloaded' })
	}
}

async function decoded(locator) {
	await checks(locator).toHaveCount(1)
	await checks.poll(() => locator.evaluate((el) => el.complete && el.naturalWidth > 0)).toBe(true)
	const url = await locator.getAttribute('src')
	assert.match(url, /^blob:/)
	return url
}

async function photoColor(locator) {
	await decoded(locator)
	return locator.evaluate((image) => {
		const canvas = document.createElement('canvas')
		canvas.width = canvas.height = 1
		const context = canvas.getContext('2d')
		context.drawImage(image, 0, 0, 1, 1)
		const [red, , blue] = context.getImageData(0, 0, 1, 1).data
		return red > blue ? 'orange' : 'blue'
	})
}

async function blobReleased(page, old) {
	assert.equal(
		await page.evaluate(async (url) => {
			try {
				return (await fetch(url)).ok
			} catch {
				return false
			}
		}, old),
		false,
		'retired object URL still resolves inside the same document',
	)
}

// Hold the actual response after the service has authorized and rendered it.
// The request is never replayed and the fixture never supplies replacement bytes.
async function holdPreview(page, path, { sizeQuery = false, batchFiles = [] } = {}) {
	const devtools = await page.context().newCDPSession(page)
	await devtools.send('Network.enable')
	const canceled = new Set()
	let held
	devtools.on('Network.loadingFailed', ({ requestId, canceled: stopped }) => {
		if (stopped) canceled.add(requestId)
	})
	devtools.on('Fetch.requestPaused', (event) => {
		const ids = idsFor(new URL(event.request.url))
		if (!held && batchFiles.every((file) => ids.includes(file.file_id))) held = event
		else void devtools.send('Fetch.continueResponse', { requestId: event.requestId }).catch(() => undefined)
	})
	await devtools.send('Fetch.enable', {
		patterns: [{ urlPattern: site + path + (sizeQuery ? '?*' : '*'), requestStage: 'Response' }],
	})
	return {
		async arrived() {
			await checks
				.poll(() => held?.responseStatusCode, { message: 'real preview response reached the gate' })
				.toBe(200)
			assert.equal(new URL(held.request.url).pathname, path)
			const header = (name) => held.responseHeaders?.find((field) => field.name.toLowerCase() === name)?.value
			const mime = header('content-type')
			if (path !== batchPath) {
				assert.match(mime, /^image\/(png|jpeg)$/)
				return { status: held.responseStatusCode, mime }
			}
			const url = new URL(held.request.url)
			const ids = idsFor(url)
			assert.ok(ids.length >= 2 && ids.length <= 4 && new Set(ids).size === ids.length)
			assert.match(url.searchParams.get('size'), /^(sm|md|lg)$/)
			assert.match(mime, /^multipart\/form-data; boundary=/)
			return {
				status: held.responseStatusCode,
				mime: mime.split(';')[0],
				items: ids.length,
				ids,
				size: url.searchParams.get('size'),
				cache: header('cache-control'),
				etag: Boolean(header('etag')),
			}
		},
		async release() {
			assert.ok(held)
			let continuation = 'continued'
			try {
				await devtools.send('Fetch.continueResponse', { requestId: held.requestId })
			} catch (error) {
				if (
					!/Invalid InterceptionId|Invalid parameters|No resource with given identifier/i.test(error.message)
				)
					throw error
				continuation = 'canceled'
			}
			if (held.networkId && canceled.has(held.networkId)) continuation = 'canceled'
			await devtools.send('Fetch.disable')
			await devtools.detach()
			return continuation
		},
	}
}

async function monitor(page, selectors, { startOn, priorPhoto } = {}) {
	await page.evaluate(
		({ selectors, startOn, priorPhoto }) => {
			window.driveWitness = { frames: 0, hits: 0, mutations: 0, checkedPhotos: 0 }
			const canvas = document.createElement('canvas')
			canvas.width = canvas.height = 8
			const context = canvas.getContext('2d', { willReadFrequently: true })
			const pixelsOf = (image) => {
				if (!image?.complete || !image.naturalWidth) return
				context.clearRect(0, 0, 8, 8)
				context.drawImage(image, 0, 0, 8, 8)
				return context.getImageData(0, 0, 8, 8).data.join(',')
			}
			const forbiddenPixels = priorPhoto ? pixelsOf(document.querySelector(priorPhoto)) : undefined
			if (priorPhoto && !forbiddenPixels) throw new Error('previous Drive photo was not decoded')
			const seen = new WeakMap()
			let started = !startOn
			function sample() {
				started ||= !!document.querySelector(startOn)
				if (!started) return
				if (selectors.some((selector) => document.querySelector(selector))) window.driveWitness.hits++
				if (forbiddenPixels) {
					for (const image of document.querySelectorAll('.browser.drive-ui button.record img')) {
						if (seen.get(image) === image.src) continue
						const pixels = pixelsOf(image)
						if (!pixels) continue
						seen.set(image, image.src)
						window.driveWitness.checkedPhotos++
						if (pixels === forbiddenPixels) window.driveWitness.hits++
					}
				}
			}
			const observer = new MutationObserver(() => {
				window.driveWitness.mutations++
				sample()
			})
			observer.observe(document.body, {
				childList: true,
				subtree: true,
				attributes: true,
				attributeFilter: ['src'],
			})
			let animation
			function paint() {
				window.driveWitness.frames++
				sample()
				animation = requestAnimationFrame(paint)
			}
			animation = requestAnimationFrame(paint)
			window.stopDriveWitness = () => {
				cancelAnimationFrame(animation)
				observer.disconnect()
				return window.driveWitness
			}
		},
		{ selectors, startOn, priorPhoto },
	)
	return async () => {
		const seen = await page.evaluate(async () => {
			for (let i = 0; i < 10; i++) await new Promise(requestAnimationFrame)
			return window.stopDriveWitness()
		})
		assert.ok(seen.frames >= 10)
		assert.equal(seen.hits, 0, 'retired preview/content appeared in the document')
		return seen
	}
}

const recordImage = (file) => `.browser.drive-ui button.record[data-file="${file.file_id}"] img`
const screenshot = (page, width, name) =>
	page.screenshot({ path: `${output}/${width}-${name}.png`, animations: 'disabled' })

async function switchAccount(owner, visitor, width) {
	const prefix = `handoff-${width}`
	const first = await owner.upload(prefix + '-decoded.png')
	const late = await owner.upload(prefix + '-pending.png')
	const neighbor = grouped ? await owner.upload(prefix + '-neighbor.png') : undefined
	const current = await visitor.upload(prefix + '-other.png', orange)
	const page = await owner.context.newPage()
	const gate = grouped
		? await holdPreview(page, batchPath, { batchFiles: [late, neighbor] })
		: await holdPreview(page, photoPath(late))
	await visit(page, searchPath(grouped ? first.file.name : prefix))
	const previous = card(page, first).locator('img')
	const previousURL = await decoded(previous)
	if (grouped) await drive(page).getByRole('searchbox').fill(prefix)
	const before = await gate.arrived()
	await checks(card(page, late).locator('img')).toHaveCount(0)
	await page.evaluate(() => (window.originalDriveDocument = true))
	const oldFiles = [first, late, ...(neighbor ? [neighbor] : [])]
	const end = await monitor(page, oldFiles.map(recordImage), {
		startOn: 'input[autocomplete=username]',
		priorPhoto: recordImage(first),
	})
	await page.locator('.identity').click()
	await btn(page, 'Sign out').click()
	const username = page.locator('input[autocomplete=username]')
	await checks(username).toBeVisible()
	await blobReleased(page, previousURL)
	await username.fill('visitor')
	await page.locator('#password').fill(password)
	await btn(page, 'Sign in').click()
	await checks(page.locator('.identity')).toBeVisible()
	const link = page.getByRole('link', { name: 'Drive', exact: true })
	if (!(await link.isVisible())) await btn(page, 'Open navigation').click()
	await link.click()
	await checks(card(page, current)).toBeVisible()
	const release = await gate.release()
	if (grouped) assert.equal(release, 'canceled')
	assert.equal(await photoColor(card(page, current).locator('img')), 'orange')
	for (const file of oldFiles) await checks(card(page, file)).toHaveCount(0)
	assert.equal(await page.evaluate(() => window.originalDriveDocument), true)
	const seen = await end()
	assert.ok(seen.checkedPhotos > 0, 'new Drive image was not observed')
	await screenshot(page, width, 'switched-account')
	return { before, release, seen }
}

async function moveWhilePending(owner, width) {
	const file = await owner.upload(`move-${width}.png`)
	const page = await owner.context.newPage()
	await visit(page, searchPath(file.file.name))
	await decoded(card(page, file).locator('img'))
	const gate = await holdPreview(page, photoPath(file), { sizeQuery: true })
	await card(page, file).click()
	const before = await gate.arrived()
	await btn(activeDialog(page), 'Move to trash').click()
	await btn(activeDialog(page), 'Confirm move to trash').click()
	await checks(activeDialog(page)).toHaveCount(0)
	await checks(card(page, file)).toHaveCount(0)
	const end = await monitor(page, [recordImage(file), 'dialog[open] .sample img'])
	const release = await gate.release()
	const seen = await end()
	await btn(drive(page), 'Trash').click()
	await checks(card(page, file)).toBeVisible()
	await decoded(card(page, file).locator('img'))
	assert.deepEqual(await (await owner.response(`/drive/files/${file.file_id}/download`, 'GET')).body(), blue)
	await screenshot(page, width, 'trash-retains-file')
	return { before, release, seen, originalBytes: blue.length }
}

async function attached(owner, prefix, count) {
	const project = await owner.json('/projects', 'POST', { title: prefix + ' project' }, [200, 201])
	const title = prefix + ' private task'
	const task = await owner.json(`/projects/${project.id}/tasks`, 'POST', { title }, [200, 201])
	const path = `/tasks/${task.id}`
	const files = []
	for (let i = 0; i < count; i++) {
		const file = await owner.upload(`${prefix}-linked-${i}.png`, i ? orange : blue)
		const saved = await owner.json(`/drive/files/${file.file_id}/attach`, 'POST', {
			task_id: task.id,
			revision: file.revision,
		})
		files.push({ file, shared: path + `/attachments/${saved.id}` })
	}
	return { project, title, path, files }
}

async function cleanupWhilePending(owner, width) {
	const prefix = `cleanup-${width}`
	const {
		title,
		files: [kept],
	} = await attached(owner, prefix, 1)
	const disposed = await owner.upload(prefix + '-disposable.png', orange)
	for (const file of [kept.file, disposed]) {
		const live = await owner.json('/drive/files?' + new URLSearchParams({ search: file.file.name }), 'GET')
		assert.equal(live.total, 1)
		assert.equal(live.files[0].file_id, file.file_id)
		await owner.response(`/drive/files/${file.file_id}`, 'PATCH', {
			revision: live.files[0].revision,
			action: 'trash',
			confirm: true,
		})
	}
	const view = await owner.context.newPage()
	const gate = grouped
		? await holdPreview(view, batchPath, { batchFiles: [disposed, kept.file] })
		: await holdPreview(view, photoPath(disposed))
	await visit(view, searchPath(prefix, true))
	const before = await gate.arrived()
	const survivor = card(view, kept.file).locator('img')
	const rechecked = []
	view.on('request', (request) => {
		if (askedFor(request, kept.file)) rechecked.push(askedFor(request, disposed))
	})
	if (grouped) await checks(survivor).toHaveCount(0)
	else await decoded(survivor)
	const page = await owner.context.newPage()
	await visit(page, '/user/settings/storage')
	await page.getByLabel('Action', { exact: true }).selectOption('purge')
	const checkbox = (file) => page.getByRole('checkbox', { name: file.file.name, exact: true })
	await checkbox(disposed).check()
	await checkbox(kept.file).check()
	await btn(page, 'Review').click()
	const dialog = activeDialog(page)
	await checks(dialog.getByText('Still in use', { exact: false })).toBeVisible()
	await checks(dialog.getByRole('button', { name: new RegExp(title) }).first()).toBeVisible()
	await screenshot(page, width, 'cleanup-protected-review')
	await btn(dialog, 'Review deletion · 1').click()
	const erase = btn(dialog, 'Delete permanently · 1')
	await checks(erase).toBeDisabled()
	await dialog.getByRole('checkbox').check()
	await dialog.getByLabel('Type DELETE to confirm').fill('DELETE')
	await erase.click()
	await checks(dialog.getByText('Completed', { exact: true })).toBeVisible()
	await btn(dialog, 'Done').click()
	await checks(checkbox(disposed)).toHaveCount(0)
	await checks(checkbox(kept.file)).toBeVisible()
	await btn(drive(view), 'Refresh').click()
	await checks(card(view, disposed)).toHaveCount(0)
	const end = await monitor(view, [recordImage(disposed)])
	const release = await gate.release()
	const seen = await end()
	await checks(card(view, kept.file)).toBeVisible()
	assert.equal(await photoColor(survivor), 'blue')
	if (grouped) {
		assert.equal(release, 'continued', 'a retained file must keep the original batch alive')
		assert.equal(rechecked.length, 0, 'refresh must not request the retained image twice')
	}
	await owner.response(`/drive/files/${disposed.file_id}/download`, 'GET', undefined, [404])
	for (const path of [kept.shared, `/drive/files/${kept.file.file_id}/download`])
		assert.deepEqual(await (await owner.response(path, 'GET')).body(), blue)
	await screenshot(view, width, 'cleanup-retains-linked-original')
	return {
		before,
		release,
		seen,
		retainedBytes: blue.length,
		removedBytes: orange.length,
		survivorRefetches: rechecked.length,
	}
}

async function revokeWhilePending(owner, visitor, width) {
	const {
		project,
		path,
		files: [first, late],
	} = await attached(owner, `revocation-${width}`, 2)
	const grant = `/projects/${project.id}/users`
	await owner.response(grant, 'POST', { username: 'visitor', permission: 0 }, [200, 201])
	const bodyText = `Synthetic attachment content ${width}`
	await owner.response(
		path,
		'PATCH',
		[
			{
				op: 'replace',
				path: '/description',
				value: `<p>${bodyText}</p><p><img src="${site}/api/v2${first.shared}" alt="Ready sample"></p><p><img src="${site}/api/v2${late.shared}" alt="Held sample"></p>`,
			},
		],
		[200],
		{ 'content-type': 'application/json-patch+json' },
	)
	const admitted = await visitor.response(path, 'GET')
	assert.equal(admitted.status(), 200)
	const memberPage = await visitor.context.newPage()
	const gate = await holdPreview(memberPage, '/api/v2' + late.shared + '/preview')
	await visit(memberPage, path)
	const body = memberPage.locator('.task-body').filter({ hasText: bodyText })
	const previousURL = await decoded(body.locator('img[alt="Ready sample"]'))
	const before = await gate.arrived()
	await checks(body.locator('img[alt="Held sample"][src^="blob:"]')).toHaveCount(0)
	const ownerPage = await owner.context.newPage()
	await visit(ownerPage, `/projects/${project.id}/settings/share`)
	const person = ownerPage.locator('.access .sharing-record').filter({ hasText: 'visitor' })
	await btn(person, 'Revoke').click()
	const revoked = ownerPage.waitForResponse(
		(response) =>
			new URL(response.url()).pathname === '/api/v2' + grant + '/visitor' &&
			response.request().method() === 'DELETE',
	)
	const restricted = memberPage.waitForResponse(
		(response) =>
			new URL(response.url()).pathname === '/api/v2' + path && [403, 404].includes(response.status()),
	)
	await btn(ownerPage.getByRole('dialog', { name: 'Revoke direct permission' }), 'Revoke access').click()
	assert.ok((await revoked).ok())
	await memberPage.evaluate(() => window.dispatchEvent(new Event('visibilitychange')))
	const denying = await restricted
	await checks(body).toHaveCount(0)
	await blobReleased(memberPage, previousURL)
	const end = await monitor(memberPage, [
		'.task-body img[alt="Ready sample"], .task-body img[alt="Held sample"]',
	])
	const release = await gate.release()
	const seen = await end()
	assert.deepEqual(await (await owner.response(late.shared, 'GET')).body(), orange)
	await screenshot(memberPage, width, 'revoked-task')
	return { before, release, seen, admitted: admitted.status(), observedDenied: denying.status() }
}

async function leaveAndReturn(owner, width) {
	const prefix = `return-${width}`
	const first = await owner.upload(prefix + '-blue.png')
	const second = await owner.upload(prefix + '-orange.png', orange)
	const page = await owner.context.newPage()
	const path = searchPath(prefix)
	const openBatch = () => holdPreview(page, batchPath, { batchFiles: [first, second] })
	const directory = page.waitForResponse(
		(response) => new URL(response.url()).pathname === '/api/v2/drive/files' && response.ok(),
	)
	const gate = await openBatch()
	await visit(page, path)
	const advertised = (await (await directory).allHeaders())['x-astering-drive-previews']
	assert.equal(advertised, '4')
	const before = await gate.arrived()
	assert.equal(before.items, 2)
	assert.equal(before.cache, 'private, no-cache')
	assert.equal(before.etag, true)
	await page.evaluate(() => (window.originalDriveDocument = true))
	await btn(drive(page), 'Storage').click()
	await checks(page.getByRole('heading', { name: 'Storage', exact: true })).toBeVisible()
	await checks(drive(page)).toHaveCount(0)
	const left = await gate.release()
	assert.equal(left, 'canceled')
	const reopening = await openBatch()
	await page.evaluate(() => history.back())
	await checks(page).toHaveURL(site + path)
	const after = await reopening.arrived()
	await checks(card(page, first).locator('img')).toHaveCount(0)
	await checks(card(page, second).locator('img')).toHaveCount(0)
	const release = await reopening.release()
	assert.equal(release, 'continued')
	assert.equal(await photoColor(card(page, first).locator('img')), 'blue')
	assert.equal(await photoColor(card(page, second).locator('img')), 'orange')
	assert.equal(await page.evaluate(() => window.originalDriveDocument), true)
	await screenshot(page, width, 'returned-new-batch')
	return { advertised, before, left, after, release }
}

async function scrollOneOut(owner, width) {
	const prefix = `scroll-${width}`
	const files = []
	for (let i = 0; i < 16; i++) {
		files.unshift(await owner.upload(`${prefix}-${i}.png`, i % 2 ? orange : blue))
	}
	const page = await owner.context.newPage()
	// A 4n+1 viewport gives its first image a separate request. Both layouts
	// still include rows 2–4 in the first full batch. Verify the four actual
	// response members before deciding which two rows to move apart.
	const gate = await holdPreview(page, batchPath, { batchFiles: files.slice(1, 4) })
	await visit(page, searchPath(prefix))
	const before = await gate.arrived()
	assert.equal(before.items, 4)
	const offset = before.ids.includes(files[0].file_id) ? 0 : 1
	const batch = files.slice(offset, offset + 4)
	assert.deepEqual(new Set(before.ids), new Set(batch.map((file) => file.file_id)))
	const [gone, , , stays] = batch
	const list = drive(page).locator('.results')
	const first = card(page, gone)
	const fourth = card(page, stays)
	for (const row of [first, fourth]) await checks(row).toBeVisible()
	await page.evaluate(
		(selectors) => {
			window.driveIntersections = selectors.map(() => null)
			const samples = selectors.map((selector) => document.querySelector(selector))
			if (samples.some((sample) => !sample)) throw new Error('test preview sample missing')
			const observer = new IntersectionObserver(
				(entries) => {
					for (const value of entries)
						window.driveIntersections[samples.indexOf(value.target)] = value.isIntersecting
				},
				{ rootMargin: '160px' },
			)
			for (const sample of samples) observer.observe(sample)
			window.stopDriveIntersections = () => observer.disconnect()
		},
		[gone, stays].map((file) => `button.record[data-file="${file.file_id}"] .sample[data-kind]`),
	)
	const intersections = () => page.evaluate(() => window.driveIntersections)
	await checks.poll(intersections).toEqual([true, true])
	const target = await list.boundingBox()
	const firstBox = await first.boundingBox()
	assert.ok(target && firstBox)
	await page.mouse.move(target.x + target.width / 2, target.y + target.height / 2)
	for (let i = 0; i < 8; i++) {
		await page.mouse.wheel(0, Math.ceil(firstBox.height / 2))
		await page.evaluate(
			() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
		)
		const [visible] = await intersections()
		if (!visible) break
	}
	await checks.poll(intersections).toEqual([false, true])
	const delta = await list.evaluate((element) => element.scrollTop)
	assert.ok(delta > 0)
	const end = await monitor(page, [recordImage(gone)])
	const release = await gate.release()
	assert.equal(release, 'continued')
	assert.equal(await photoColor(fourth.locator('img')), offset ? 'orange' : 'blue')
	await checks(first.locator('img')).toHaveCount(0)
	const seen = await end()
	await screenshot(page, width, 'batch-scroll-shared-request')
	const fresh = page.waitForRequest((request) => askedFor(request, gone))
	await page.mouse.wheel(0, -delta)
	await checks.poll(intersections).toEqual([true, true])
	await fresh
	assert.equal(await photoColor(first.locator('img')), offset ? 'blue' : 'orange')
	await page.evaluate(() => window.stopDriveIntersections())
	return { before, offset, release, delta, seen, leftItemReadAgain: true }
}

async function retryOnlyFailed(owner, width) {
	const prefix = `retry-${width}`
	const stable = await owner.upload(prefix + '-blue.png')
	const missing = await owner.upload(prefix + '-orange.png', orange)
	const page = await owner.context.newPage()
	const gate = await holdPreview(page, batchPath, { batchFiles: [stable, missing] })
	// Temporarily make one generated original unreadable in this run's private store.
	// The same bytes and inode are restored before the user retries.
	assert.ok(fixtureFiles?.endsWith('/files') && Number.isSafeInteger(missing.file_id) && missing.file_id > 0)
	const original = `${fixtureFiles}/${missing.file_id}`
	const removed = original + '.fixture-held'
	assert.ok(lstatSync(original).isFile() && !existsSync(removed))
	assert.deepEqual(readFileSync(original), orange)
	renameSync(original, removed)
	let before, release
	const stableThumb = card(page, stable).locator('img')
	const missingThumb = card(page, missing).locator('img')
	try {
		await visit(page, searchPath(prefix))
		before = await gate.arrived()
		assert.equal(before.items, 2)
		assert.equal(before.cache, 'private, no-store')
		assert.equal(before.etag, false)
		release = await gate.release()
		assert.equal(release, 'continued')
		assert.equal(await photoColor(stableThumb), 'blue')
		await checks(card(page, missing).locator('.lucide-image-off')).toBeVisible()
		await checks(missingThumb).toHaveCount(0)
		await screenshot(page, width, 'batch-one-preview-unavailable')
	} finally {
		assert.equal(existsSync(original), false)
		renameSync(removed, original)
	}
	const stableURL = await decoded(stableThumb)
	const requests = []
	page.on('request', (request) => {
		const url = new URL(request.url())
		if (url.pathname === batchPath) requests.push(idsFor(url))
		else if (url.pathname === photoPath(stable)) requests.push([stable.file_id])
		else if (url.pathname === photoPath(missing)) requests.push([missing.file_id])
	})
	const recovered = page.waitForResponse(
		(response) => new URL(response.url()).pathname === photoPath(missing),
	)
	await btn(drive(page), 'Refresh').click()
	const status = (await recovered).status()
	assert.equal(status, 200)
	assert.equal(await photoColor(missingThumb), 'orange')
	assert.equal(await stableThumb.getAttribute('src'), stableURL)
	assert.deepEqual(requests, [[missing.file_id]])
	await screenshot(page, width, 'batch-retry-only-one')
	return { before, release, recoveredStatus: status, retriedItems: requests[0].length }
}

const results = { browser: browser.version(), grouped, cases: {} }
const persist = () => writeFileSync(output + '/results.json', JSON.stringify(results, null, 2) + '\n')
// The switch fixture signs out the primary browser session, so run it last.
const ordered = [...cases.filter((name) => name !== 'switch'), ...cases.filter((name) => name === 'switch')]
try {
	for (const width of widths) {
		const owner = await actor('mapper', width)
		const visitor = ordered.some((name) => ['switch', 'revoke'].includes(name))
			? await actor('visitor', width)
			: undefined
		const contexts = [owner.context, visitor?.context].filter(Boolean)
		try {
			for (const name of ordered) {
				const key = `${width}-${name}`
				const scenario = {
					switch: () => switchAccount(owner, visitor, width),
					trash: () => moveWhilePending(owner, width),
					cleanup: () => cleanupWhilePending(owner, width),
					revoke: () => revokeWhilePending(owner, visitor, width),
					return: () => leaveAndReturn(owner, width),
					retry: () => retryOnlyFailed(owner, width),
					scroll: () => scrollOneOut(owner, width),
				}[name]
				try {
					results.cases[key] = await scenario()
				} catch (error) {
					const pages = contexts.flatMap((context) => context.pages())
					const snapshots = await Promise.allSettled(
						pages.map((page, index) => screenshot(page, width, `${name}-failure-${index + 1}`)),
					)
					results.cases[key] = {
						failed: error.name,
						modules: [...owner.modules, ...(visitor?.modules ?? [])],
						screenshots: snapshots.filter((value) => value.status === 'fulfilled').length,
					}
					throw error
				}
				owner.assertQuiet()
				visitor?.assertQuiet()
				console.log('PASS', key, JSON.stringify(results.cases[key]))
				persist()
				await Promise.all(contexts.flatMap((context) => context.pages().map((page) => page.close())))
			}
		} finally {
			persist()
			await Promise.all(contexts.map((context) => context.close()))
		}
	}
} finally {
	await browser.close()
}
