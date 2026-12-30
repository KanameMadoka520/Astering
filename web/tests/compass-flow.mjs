import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { chromium, firefox, webkit, expect as baseExpect } from '@playwright/test'
import {
	historyNavigation,
	libraryNavigation,
	readerContinuity,
	settingsGuard,
	teamContribution,
	writerDetails,
	writerTouch,
} from './compass-flow-legacy-cases.mjs'
import { writerScope } from './compass-flow-writer-scope.mjs'
import { imageRecovery, imageReplacement } from './compass-flow-writer-images.mjs'
import { writerFocus, writerReceipt } from './compass-flow-writer-receipt.mjs'
import { compassCreateRequest, createMediaReceipt, createReceipt } from './compass-flow-create-receipt.mjs'
import { editTags } from './compass-flow-tags.mjs'
import { readerDeleteRace, readerLinks } from './compass-flow-reader-links.mjs'
import { coreChain, visualRoot } from './compass-flow-root-specs.mjs'
import { libraryTails } from './compass-flow-library-tails.mjs'
import { activeReaderAccess, activeWriterAccess, lockedSpaceScope } from './compass-flow-active-access.mjs'
import { historyPages } from './compass-flow-history-pages.mjs'
import { libraryRestore } from './compass-flow-library-restore.mjs'
import { libraryPaths, privateArchive } from './compass-flow-library-paths.mjs'
import { markdownJourney } from './compass-flow-exports.mjs'
import { exportAccess } from './compass-flow-export-access.mjs'
import {
	draftJourney,
	identityJourney,
	libraryJourney,
	libraryRecoveryJourney,
	orphanDraftJourney,
	readerJourney,
	recoveryJourney,
	settingsConflictJourney,
	settingsJourney,
	teamSettingsJourney,
	versionConflictJourney,
} from './compass-flow-reading.mjs'

const {
	LAB_ORIGIN: origin,
	LAB_DATABASE: database,
	COMPASS_EVIDENCE: output,
	COMPASS_VERSION: version,
	COMPASS_SUITE: suite,
	SYNTHETIC_LAB_LOGIN: password,
	ENGINE: engine,
} = process.env
assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/)
assert.match(database, /^rehearsal_[0-9a-f]{12}_b$/)
assert.ok(output && password && !process.env.DATABASE_URL)
const legacy = version === 'legacy'
const expect = baseExpect.configure({ timeout: 12_000 })
const browser = await { chromium, firefox, webkit }[engine].launch({
	executablePath: process.env.BROWSER_PATH,
})
const seedImage = await readFile(new URL('../../frontend/tests/fixtures/image-blue.png', import.meta.url))
const button = (root, name) => root.getByRole('button', { name, exact: true })
const landscapeTitle = 'Coastal observation journal'
const entryTitle = 'The notes beside the breakwater'
const originalBody = 'Each mark on the breakwater records a water level.'
const networkChanges = new WeakMap()
const traceHistory = process.env.COMPASS_HISTORY_TRACE === '1' && suite === 'history-navigation'
const assetFrame = /\/assets\/[\w.-]+\.(?:js|css)(?=[:?#\s)\]]|$)/g
function historyError(error) {
	const name = /^[A-Za-z]{0,32}(?:Error|Exception)$/.test(error?.name) ? error.name : '(empty or unknown)'
	const message = typeof error === 'string' ? error : typeof error?.message === 'string' ? error.message : ''
	const category = [
		[/^script error\.?$/i, 'script error'],
		[/resizeobserver loop/i, 'ResizeObserver loop notification'],
		[/unable to preload css/i, 'CSS preload'],
		[/load request cancelled|load cancelled|cancelled/i, 'load cancelled'],
		[/importing a module script failed|dynamically imported module|module script/i, 'module loading'],
		[/networkerror|load failed|failed to fetch/i, 'network loading'],
		[/abort/i, 'aborted'],
	].find(([pattern]) => pattern.test(message))?.[1]
	return {
		name,
		category: category ?? (message ? 'other message' : 'empty message'),
		frames: [...new Set(`${message}\n${error?.stack ?? ''}`.match(assetFrame))].slice(0, 5),
	}
}
const articleContent = (file) =>
	`<h2>Before the tide</h2><p>${originalBody}</p>` +
	`<img data-compass-image="${file}" alt="Blue reference photograph" width="96" height="64">` +
	'<h3>Return to the harbor</h3><p>Measure again when the wind changes direction.</p>'

async function actor(username, width = 390, height = 844, configureLanguage = true) {
	const context = await browser.newContext({
		locale: 'en-US',
		viewport: { width, height },
		reducedMotion: 'reduce',
		serviceWorkers: 'block',
		hasTouch: width < 600,
		isMobile: width < 600 && engine !== 'firefox',
	})
	const errors = []
	await context.route('**/*', (route) => {
		const url = new URL(route.request().url())
		if (url.origin === origin || ['data:', 'blob:'].includes(url.protocol)) return route.continue()
		return route.abort()
	})
	const login = await context.request.post(origin + '/api/v2/login', { data: { username, password } })
	assert.equal(login.status(), 200, 'synthetic account sign-in')
	const { token } = await login.json()
	assert.ok(token)
	if (legacy)
		await context.addInitScript(
			({ origin, token }) => {
				localStorage.setItem('API_URL', origin)
				localStorage.setItem('token', token)
			},
			{ origin, token },
		)
	const page = await context.newPage()
	page.setDefaultTimeout(13_000)
	const started = performance.now()
	const note = (phase) => {
		if (traceHistory) console.log('History trace', Math.round(performance.now() - started), phase)
	}
	if (traceHistory) {
		await page.exposeBinding('__compassHistoryEvent', (_source, event, state, error) =>
			note({ event, ...state, ...(error ? historyError(error) : {}) }),
		)
		await page.addInitScript(() => {
			const report = (event, error) => {
				const { type, isTrusted } = event
				const state = { timeOrigin: performance.timeOrigin, visibility: document.visibilityState, isTrusted }
				void window.__compassHistoryEvent(type, state, error).catch(() => {})
			}
			window.addEventListener('error', (event) =>
				report(event, {
					name: event.error?.name,
					message: event.error?.message ?? event.message,
					stack: event.error?.stack,
				}),
			)
			window.addEventListener('unhandledrejection', (event) =>
				report(event, {
					name: event.reason?.name,
					message: event.reason?.message,
					stack: event.reason?.stack,
				}),
			)
			window.addEventListener('vite:preloadError', (event) =>
				report(event, {
					name: event.payload?.name,
					message: event.payload?.message,
					stack: event.payload?.stack,
				}),
			)
			window.addEventListener('pageshow', (event) => report(event))
			window.addEventListener('pagehide', (event) => report(event))
		})
		const traceRequest = (kind) => (request) => {
			const url = new URL(request.url())
			if (request.isNavigationRequest())
				note({ event: kind + ' document', revision: url.searchParams.has('revision') })
			if (/^\/assets\/(?:Badge|service)-[\w-]+\.(?:js|css)$/.test(url.pathname))
				note({ event: kind + ' asset', asset: url.pathname })
		}
		page.on('request', traceRequest('started'))
		page.on('requestfinished', traceRequest('finished'))
	}
	page.on('pageerror', (error) => {
		errors.push(error.name)
		if (traceHistory) note({ event: 'pageerror', ...historyError(error) })
		const missing = error.message.match(/\b[a-zA-Z.]+ is not a function\b/)?.[0]
		if (missing) console.log(version, 'page error', error.name, missing)
	})
	page.on('response', (res) => {
		if (traceHistory) {
			const path = new URL(res.url()).pathname
			const history = /^\/api\/v2\/compass\/entries\/\d+\/revisions(\/\d+)?$/.exec(path)
			if (history) {
				const event = history[1] ? 'revision read' : 'revision list'
				note({ event, status: res.status() })
				if (!history[1] && res.ok())
					void res
						.json()
						.then((data) => note({ event, rows: Array.isArray(data?.items) ? data.items.length : null }))
						.catch(() => {})
			}
		}
		if (res.status() >= 400 && ['script', 'stylesheet'].includes(res.request().resourceType()))
			console.log(version, 'asset response', res.status(), new URL(res.url()).pathname)
	})
	page.on('requestfailed', (req) => {
		if (req.failure()?.errorText.includes('ERR_NETWORK_CHANGED')) {
			networkChanges.set(page, (networkChanges.get(page) ?? 0) + 1)
			return
		}
		if (['script', 'stylesheet'].includes(req.resourceType()))
			console.log(version, 'asset request failed', new URL(req.url()).pathname, req.failure()?.errorText)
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
	const call = async (path, data, method, status) => (await request(path, data, method, status)).json()
	if (configureLanguage)
		await request('/user/settings/general', { language: 'en' }, 'PATCH', [200, 204], {
			'content-type': 'application/merge-patch+json',
		})
	async function upload(bytes = seedImage, name = 'blue-reference.png', mimeType = 'image/png') {
		const response = await context.request.post(origin + '/api/v2/drive/files', {
			headers: { authorization: 'Bearer ' + token },
			multipart: { file: { name, mimeType, buffer: bytes } },
		})
		assert.equal(response.status(), 200)
		return (await response.json()).file_id
	}
	return { username, context, page, errors, request, call, upload, note }
}

async function visit(page, path) {
	for (let attempt = 1; attempt <= 3; attempt++) {
		const failed = networkChanges.get(page) ?? 0
		let interrupted = false
		try {
			await page.goto(origin + path)
		} catch (error) {
			if (!error.message.includes('ERR_NETWORK_CHANGED')) throw error
			interrupted = true
		}
		const count = (networkChanges.get(page) ?? 0) - failed
		if (!count && !interrupted) return
		console.log(version, 'ERR_NETWORK_CHANGED during read navigation', attempt, count)
		await page.waitForTimeout(500 * attempt)
	}
	throw new Error('Loopback navigation repeatedly interrupted by host network changes')
}

async function entry(person, space, options = {}) {
	return person.call(
		`/compass/spaces/${space.id}/entries`,
		{ kind: 'memory', theme: 'inherit', state: 'active', title: entryTitle, ...options },
		'POST',
		201,
	)
}

async function shot(page, name) {
	await page.evaluate(() => document.fonts.ready)
	await page.screenshot({ path: join(output, name + '.png'), animations: 'disabled' })
	const overflow = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)
	assert.ok(overflow <= 1, `${name} overflows by ${overflow}px`)
}

async function decoded(image) {
	await expect(image).toBeVisible()
	await expect(image).toHaveAttribute('src', /^blob:/)
	await expect.poll(() => image.evaluate((img) => img.complete && img.naturalWidth > 0)).toEqual(true)
}

async function illustration(owner) {
	const blob = await owner.upload()
	const space = await owner.call(
		'/compass/spaces',
		{ title: landscapeTitle, theme: 'nebula', motto: 'Record observations before drawing conclusions.' },
		'POST',
		201,
	)
	const path = `/compass/spaces/${space.id}`
	const row = await entry(owner, space, {
		pinned: true,
		category: 'Coast',
		tags: ['observations', 'tide'],
		quote: 'Measure first. Compare on the next visit.',
		content: articleContent(blob),
	})
	return { path, space, row, item: `/compass/entries/${row.id}`, blob }
}

async function exportWithImages(page, name, bytes, extension = 'png') {
	if (legacy) await button(page.getByRole('group', { name: 'Entry actions' }), 'Export').click()
	else {
		await button(page, 'Entry actions').click()
		await button(page.getByRole('dialog'), 'Export entry').click()
	}
	const downloaded = page.waitForEvent('download')
	await button(
		legacy ? page : page.getByRole('dialog'),
		legacy ? 'Download with images (.zip)' : 'Download ZIP',
	).click()
	const result = await downloaded
	assert.match(result.suggestedFilename(), /\.zip$/)
	assert.equal(await result.failure(), null)
	const archive = join(output, name + '.zip')
	await result.saveAs(archive)
	const names = execFileSync('unzip', ['-Z1', archive], { encoding: 'utf8' }).trim().split('\n')
	const markdown = names.find((file) => file.endsWith('.md'))
	const pictures = names.filter((file) => file.endsWith('.' + extension))
	assert.ok(markdown)
	assert.equal(pictures.length, bytes.length)
	const actual = pictures.map((file) => execFileSync('unzip', ['-p', archive, file]))
	for (const original of bytes) assert.ok(actual.some((file) => file.equals(original)))
	const text = execFileSync('unzip', ['-p', archive, markdown], { encoding: 'utf8' })
	for (const picture of pictures) assert.ok(text.includes(picture))
	return text
}

async function contrast(owner) {
	const { page, context } = owner
	const { path, space, row, item, blob } = await illustration(owner)
	await entry(owner, space, {
		title: 'The other journal entry',
		kind: 'principle',
		content: '<p>Weather along the shore.</p>',
	})
	const image = () => page.locator(`img[data-compass-image="${blob}"]`).last()
	const privateImage = async () => {
		const raw = await owner.request(`${path}/images/${blob}`)
		assert.deepEqual(await raw.body(), seedImage)
		assert.match(raw.headers()['cache-control'], /private/i)
	}
	const saved = await owner.call(
		path,
		{
			title: space.title,
			theme: 'nebula',
			motto: space.motto,
			revision: space.revision,
			background_file_id: blob,
			background_focus_x: 25,
			background_focus_y: 75,
			background_scrim: 'strong',
		},
		'PUT',
	)
	assert.equal(saved.background_file_id, blob)
	console.log(version, 'persisted illustrated space and entry')
	for (const [width, height] of [
		[390, 844],
		[1366, 880],
	]) {
		await page.setViewportSize({ width, height })
		await visit(page, path)
		await expect(page.getByRole('heading', { name: landscapeTitle, exact: true, level: 1 })).toBeVisible()
		const backdrop = page
			.locator(legacy ? '.compass-sky-header .compass-backdrop__image' : '.poster img')
			.first()
		await decoded(backdrop)
		await expect(backdrop).toHaveCSS('object-position', '25% 75%')
		await shot(page, `${width}-library-background`)
		await visit(page, item)
		await expect(page.getByRole('heading', { name: entryTitle, exact: true, level: 1 })).toBeVisible()
		await decoded(image())
		await expect(page.getByText(originalBody, { exact: true })).toBeVisible()
		await shot(page, `${width}-reader`)
		const before = page.url()
		if (legacy) {
			if (width < 600) await page.locator('details.compass-toc summary').click()
			await page
				.getByRole('navigation', { name: 'Contents' })
				.getByRole('link', { name: 'Return to the harbor' })
				.click()
		} else {
			const rail = page.getByRole('navigation', { name: 'Contents' })
			if (await rail.isVisible()) await button(rail, 'Return to the harbor').click()
			else {
				await button(page, 'Contents').click()
				await button(page.getByRole('dialog'), 'Return to the harbor').click()
			}
		}
		await expect(page.getByRole('heading', { name: 'Return to the harbor' })).toBeFocused()
		await expect(page).toHaveURL(before)
		if (width > 1000 && engine === 'chromium') {
			await page.emulateMedia({ media: 'print' })
			await expect(page.locator(legacy ? '.navbar' : '.mast')).toBeHidden()
			await expect(page.getByRole('heading', { name: entryTitle, exact: true, level: 1 })).toBeVisible()
			await page.pdf({ path: join(output, 'printed-entry.pdf'), format: 'A4', printBackground: true })
			await page.emulateMedia({ media: 'screen' })
		}
		if (width === 390)
			assert.match(await exportWithImages(page, 'original-image', [seedImage]), /Each mark on the breakwater/)
		await visit(page, item + '/edit')
		await expect(
			page.getByRole('textbox', { name: legacy ? 'Title' : 'Entry title', exact: true }),
		).toHaveValue(entryTitle)
		await expect(page.locator('.ProseMirror[contenteditable="true"]').last()).toContainText(originalBody)
		await decoded(page.locator('.ProseMirror img').last())
		if (!legacy && width === 390) {
			const line = page.locator('.controls small[role=status]')
			await expect(line).toBeVisible()
			assert.ok(await line.evaluate((node) => node.clientWidth > 200 && node.clientHeight < 28))
		}
		await shot(page, `${width}-writer`)
	}
	console.log(version, '390 and 1366 illustrated library, reader and writer fit')
	await privateImage()
	await owner.call(item, { ...row, content: '<p>The current entry no longer includes the image.</p>' }, 'PUT')
	await privateImage()
	await visit(page, item + '/history?revision=1')
	await decoded(image())
	await shot(page, '1366-historical-image')
	await page.setViewportSize({ width: 390, height: 844 })
	await visit(page, path)
	const search = page.getByRole('searchbox', { name: legacy ? 'Search entries' : 'Search writings' })
	await search.fill('other journal')
	await expect.poll(() => new URL(page.url()).searchParams.get('q')).toBe('other journal')
	await page.reload()
	await expect(search).toHaveValue('other journal')
	await expect(page.getByText('The other journal entry', { exact: true })).toBeVisible()
	await shot(page, '390-library-filter')
	const cleared = await owner.call(
		path,
		{
			title: space.title,
			theme: 'nebula',
			motto: space.motto,
			revision: saved.revision,
			background_file_id: 0,
		},
		'PUT',
	)
	assert.equal(cleared.theme, 'nebula')
	assert.ok(!cleared.background_file_id)
	await page.setViewportSize({ width: 390, height: 844 })
	await visit(page, path)
	await expect(page.getByRole('heading', { name: landscapeTitle, exact: true, level: 1 })).toBeVisible()
	await expect(
		page.locator(legacy ? '.compass-sky-header .compass-backdrop__image' : '.poster img'),
	).toHaveCount(0)
	assert.deepEqual(await (await owner.request(`/drive/files/${blob}/download`)).body(), seedImage)
	await shot(page, '390-library-theme-restored')
	await owner.request(
		'/user/settings/general',
		{ frontend_settings: { color_schema: 'dark' } },
		'PATCH',
		[200, 204],
		{
			'content-type': 'application/merge-patch+json',
		},
	)
	await page.emulateMedia({ colorScheme: 'dark' })
	await visit(page, item)
	if (legacy) await expect(page.locator('html')).toHaveClass(/\bdark\b/)
	else await expect(page.locator('html')).toHaveAttribute('data-tone', 'dark')
	await expect(page.getByRole('heading', { name: entryTitle, exact: true, level: 1 })).toBeVisible()
	await shot(page, '390-reader-dark')
	assert.deepEqual(owner.errors, [])
	await context.close()
	console.log(
		version,
		'historical image accessible, cleared background restores theme and preserves original file',
	)
}

async function editing(owner) {
	const { page, context } = owner
	const { path, item, row } = await illustration(owner)
	const title = page.getByRole('textbox', { name: legacy ? 'Title' : 'Entry title', exact: true })
	const body = page.locator('.ProseMirror[contenteditable="true"]').last()
	const save = legacy ? page.locator('.compass-desk__save') : button(page, 'Save')
	const local = 'A draft from the north side'
	await page.setViewportSize({ width: 320, height: 690 })
	await visit(page, item + '/edit')
	await expect(title).toHaveValue(entryTitle)
	await title.fill(local)
	await body.fill('My local waterline notes remain on the device.')
	if (!legacy) {
		const details = button(page, 'Entry details')
		const tags = page.getByRole('textbox', { name: /^Tags \(/ })
		await expect(details).toHaveAttribute('aria-expanded', 'false')
		await expect(tags).toBeHidden()
		await details.click()
		await tags.fill('observations')
		await tags.press(',')
		await expect(tags).toHaveAccessibleName('Tags (2/24)')
		await tags.fill('夜航')
		await tags.press('Enter')
		await expect(tags).toHaveAccessibleName('Tags (3/24)')
	}
	await expect(page.getByText(/draft (saved|is saved)|locally|on this device/i).first()).toBeVisible()
	await page.reload()
	await expect(title).toHaveValue(local)
	await expect(body).toContainText('My local waterline notes remain on the device.')
	const remote = await owner.call(item, { ...row, title: 'The other tab changed its title' }, 'PUT')
	const clash = page.waitForResponse(
		(response) => response.request().method() === 'PUT' && response.url().endsWith(item),
	)
	await save.click()
	assert.equal((await clash).status(), 409)
	await shot(page, '320-edit-conflict')
	await button(page, legacy ? 'Keep my version' : 'Keep draft and edit').click()
	await expect(title).toHaveValue(local)
	await expect(body).toContainText('My local waterline notes remain on the device.')
	const write = page.waitForResponse(
		(response) => response.request().method() === 'PUT' && response.url().endsWith(item),
	)
	await body.focus()
	if (!legacy) {
		await body.press('End')
		await body.evaluate((node) => {
			const selection = document.getSelection()
			window.compassEditorBeforeSave = {
				node,
				anchor: selection?.anchorNode,
				offset: selection?.anchorOffset,
			}
		})
	}
	await body.press('Control+s')
	assert.equal((await write).status(), 200)
	await expect(page).toHaveURL(origin + item + '/edit')
	await expect(title).toHaveValue(local)
	if (!legacy) {
		await expect(body).toBeFocused()
		assert.ok(
			await body.evaluate((node) => {
				const { node: previous, anchor, offset } = window.compassEditorBeforeSave
				const selection = document.getSelection()
				return node === previous && selection?.anchorNode === anchor && selection?.anchorOffset === offset
			}),
		)
	}
	const edited = await owner.call(item)
	assert.equal(edited.revision, remote.revision + 1)
	assert.equal(edited.pinned, true)
	assert.ok(edited.content.includes('My local waterline notes remain on the device.'))
	if (!legacy) assert.deepEqual(edited.tags, ['observations', 'tide', '夜航'])
	await shot(page, '320-edit-saved')
	if (!legacy) {
		await button(page, 'Read entry').click()
		await expect(page.getByRole('heading', { name: local, exact: true, level: 1 })).toBeVisible()
	}
	await visit(page, item + '/history?revision=1')
	const restore = button(page, legacy ? 'Restore this version' : 'Restore version')
	await restore.click()
	const restoration = page.waitForResponse(
		(response) =>
			response.request().method() === 'POST' && response.url().endsWith(item + '/revisions/1/restore'),
	)
	await button(page.getByRole('dialog'), legacy ? 'Restore version 1' : 'Confirm restore').click()
	assert.equal((await restoration).status(), 200)
	const restored = await owner.call(item)
	assert.equal(restored.revision, edited.revision + 1)
	assert.equal(restored.title, row.title)
	assert.equal(restored.content, row.content)
	assert.equal(restored.pinned, row.pinned)
	await visit(page, path + '/write?kind=principle')
	await title.fill('First draft while offline')
	await body.fill('The observation is recorded on the device before internet access returns.')
	await context.setOffline(true)
	try {
		await save.click()
		await expect(page.getByText(/offline|connection|network/i).first()).toBeVisible()
		await expect(title).toHaveValue('First draft while offline')
	} finally {
		await context.setOffline(false)
	}
	const creation = page.waitForResponse((response) =>
		compassCreateRequest(response.request(), '/api/v2' + path + '/entries', legacy),
	)
	await (legacy ? save : save.or(button(page, 'Retry previous save'))).click()
	const created = await creation
	assert.equal(created.status(), 201)
	const newRow = await created.json()
	await expect(page).toHaveURL(origin + `/compass/entries/${newRow.id}/edit`)
	await expect(title).toHaveValue('First draft while offline')
	assert.equal((await owner.call(`/compass/entries/${newRow.id}`)).kind, 'principle')
	await shot(page, '320-edit-created')
	assert.deepEqual(owner.errors, [])
	await context.close()
	console.log(
		version,
		'draft restored, offline save retried, conflict compared, Ctrl+S retained desk, history restored',
	)
}

async function firstDraft(owner) {
	const { page, context } = owner
	const space = await owner.call('/compass/spaces', { title: 'Winter isobars', theme: 'aurora' }, 'POST', 201)
	const other = await owner.call('/compass/spaces', { title: 'Surface samples', theme: 'solar' }, 'POST', 201)
	const path = `/compass/spaces/${space.id}`
	const write = path + '/write'
	const endpoint = '/api/v2' + path + '/entries'
	const name = 'Wind readings to keep'
	const text = 'Repeat the reading after the temperature drops. 静下来再读一次。'
	const title = page.getByRole('textbox', { name: legacy ? 'Title' : 'Entry title', exact: true })
	const body = page.locator('.ProseMirror[contenteditable="true"]').last()
	const save = legacy ? page.locator('.compass-desk__save') : button(page, 'Save')
	const back = legacy ? page.locator('.compass-desk__back') : button(page, 'Back to library')
	const writes = []
	const receipt = (request) => compassCreateRequest(request, endpoint, legacy)
	page.on('request', (request) => {
		if (receipt(request)) writes.push(request)
	})
	await page.setViewportSize({ width: 320, height: 690 })
	await visit(page, write + '?kind=principle')
	await title.fill(name)
	await body.fill(text)
	const firstDocument = await page.evaluate(() => performance.timeOrigin)
	await back.click()
	const leaving = page.getByRole('dialog', { name: 'Leave without saving?', exact: true })
	await shot(page, '320-first-draft-leave')
	await button(leaving, 'Leave and keep the draft').click()
	await expect(page).toHaveURL(origin + path)
	assert.equal(await page.evaluate(() => performance.timeOrigin), firstDocument)
	await expect(page.getByText('An unsaved new entry is waiting on this device.')).toBeVisible()
	assert.equal(writes.length, 0)
	assert.equal((await owner.call(path + '/entries')).total, 0)

	await visit(page, `/compass/spaces/${other.id}/write`)
	await expect(title).toHaveValue('')
	await expect(body).toHaveText('')
	assert.equal((await owner.call(`/compass/spaces/${other.id}/entries`)).total, 0)
	await visit(page, write)
	await expect(title).toHaveValue(name)
	await expect(body).toHaveText(text)
	await shot(page, '320-first-draft-reopened')

	await context.setOffline(true)
	try {
		await save.click()
		await expect(page.getByText(/offline|connection|network/i).first()).toBeVisible()
		await expect(title).toHaveValue(name)
		await expect(body).toHaveText(text)
		await shot(page, '320-first-draft-offline')
	} finally {
		await context.setOffline(false)
	}
	await page.waitForFunction(() => navigator.onLine)
	assert.equal((await owner.call(path + '/entries')).total, 0)
	const attempted = writes.length
	const created = page.waitForResponse((response) => receipt(response.request()))
	void created.catch(() => {})
	const retry = button(page, 'Retry previous save')
	await (legacy ? save : save.or(retry)).click()
	const response = await created
	assert.equal(response.status(), 201)
	const published = await response.json()
	const item = `/compass/entries/${published.id}`
	await expect(page).toHaveURL(origin + item + '/edit')
	await expect(title).toHaveValue(name)
	await expect(body).toHaveText(text)
	assert.equal(writes.length, attempted + 1)
	if (!legacy && attempted) {
		const previous = writes[attempted - 1]
		const retried = response.request()
		assert.ok(previous.headers()['idempotency-key'])
		assert.equal(retried.headers()['idempotency-key'], previous.headers()['idempotency-key'])
		assert.deepEqual(retried.postDataJSON(), previous.postDataJSON())
	}
	const kept = await owner.call(item)
	assert.equal(kept.title, name)
	assert.equal(kept.kind, 'principle')
	assert.ok(kept.content.includes(text))
	assert.equal((await owner.call(path + '/entries')).total, 1)
	await shot(page, '320-first-draft-published')
	assert.deepEqual(owner.errors, [])
	await context.close()
	console.log(
		version,
		'first draft survives leaving, crossing spaces, reopening and offline before one create',
	)
}

async function writerLimits(owner) {
	const { page, context } = owner
	const space = await owner.call('/compass/spaces', { title: 'Field sketches', theme: 'aurora' }, 'POST', 201)
	const path = `/compass/spaces/${space.id}`
	const title = page.getByRole('textbox', { name: legacy ? 'Title' : 'Entry title', exact: true })
	const subtitle = page.getByRole('textbox', { name: 'Subtitle', exact: true })
	const save = legacy ? page.locator('.compass-desk__save') : button(page, 'Save')
	const endpoint = '/api/v2' + path + '/entries'
	const receipt = (request) => compassCreateRequest(request, endpoint, legacy)
	const creates = []
	page.on('request', (request) => {
		if (receipt(request)) creates.push(request)
	})
	await visit(page, path + '/write')
	const body = page.locator('.ProseMirror[contenteditable="true"]').last()
	await body.fill('These observations need an accessible title.')
	await shot(page, '390-writer-invalid-baseline')
	await save.click()
	await expect(title).toBeFocused()
	await expect(title).toHaveAttribute('aria-invalid', 'true')
	await expect(title).toHaveAccessibleDescription('Give this entry a title before saving.')
	await title.fill('c'.repeat(160))
	await expect(page.getByText('160 / 200', { exact: true })).toBeVisible()
	await expect(title).not.toHaveAttribute('aria-invalid')
	await title.fill('c'.repeat(203))
	await expect(title).toHaveAttribute('aria-invalid', 'true')
	await expect(page.getByText('203 / 200', { exact: true })).toBeVisible()
	await expect(page.getByText('3 characters over the limit of 200.', { exact: true })).toBeVisible()
	await subtitle.focus()
	await page.keyboard.press('Control+s')
	await expect(title).toBeFocused()
	assert.equal(creates.length, 0)
	assert.equal((await owner.call(path + '/entries')).total, 0)
	await shot(page, '390-writer-title-over-limit')
	await title.fill('A corrected field sketch')
	await expect(title).not.toHaveAttribute('aria-invalid')
	await subtitle.fill('b'.repeat(601))
	await expect(page.getByText('601 / 600', { exact: true })).toBeVisible()
	await save.click()
	await expect(subtitle).toBeFocused()
	await expect(subtitle).toHaveAttribute('aria-invalid', 'true')
	assert.equal(creates.length, 0)
	await subtitle.fill('Rechecked before sunrise')
	await expect(subtitle).not.toHaveAttribute('aria-invalid')
	const created = page.waitForResponse((response) => receipt(response.request()))
	void created.catch(() => {})
	await save.click()
	const response = await created
	assert.equal(response.status(), 201)
	const item = `/compass/entries/${(await response.json()).id}`
	await expect(page).toHaveURL(origin + item + '/edit')
	const stored = await owner.call(item)
	assert.equal(stored.title, 'A corrected field sketch')
	assert.equal(stored.subtitle, 'Rechecked before sunrise')
	assert.equal(creates.length, 1)
	assert.deepEqual(owner.errors, [])
	await context.close()
	console.log(version, 'blank and over-limit title holds focus and submits once after correction')
}

async function permissions(owner) {
	const member = await actor('reader')
	const { page, context } = member
	const { path, item, blob } = await illustration(owner)
	for (const sensitive of [path, path + '/entries', item, item + '/revisions', `${path}/images/${blob}`])
		await member.request(sensitive, undefined, 'GET', [403, 404])
	await visit(page, item)
	await expect(page.getByRole('heading', { name: entryTitle, exact: true, level: 1 })).toHaveCount(0)
	await expect(page.getByText(originalBody, { exact: true })).toHaveCount(0)
	const team = await owner.call('/teams', { name: 'North Shore Observers' }, 'POST', [200, 201])
	const roster = `/teams/${team.id}/members`
	await owner.request(roster, { username: 'reader' }, 'POST', [200, 201])
	const space = await owner.call(
		'/compass/spaces',
		{ title: 'Shared high-water marks', theme: 'ink', team_id: team.id },
		'POST',
		201,
	)
	const shared = `/compass/spaces/${space.id}`
	const teamEntry = await entry(owner, space, { title: 'A shared waterline', content: articleContent(blob) })
	const teamItem = `/compass/entries/${teamEntry.id}`
	await member.request(teamItem)
	await member.request(`${shared}/images/${blob}`)
	await member.request(shared, { ...space, title: 'Unauthorized settings change' }, 'PUT', [403, 404])
	const contribution = await entry(member, space, { title: 'A member can write' })
	assert.equal(contribution.title, 'A member can write')
	await visit(page, teamItem)
	await expect(page.getByRole('heading', { name: teamEntry.title, exact: true, level: 1 })).toBeVisible()
	await decoded(page.locator(`img[data-compass-image="${blob}"]`).last())
	await shot(page, '390-team-member-reader')
	await visit(page, shared + '/settings')
	await expect(page.getByRole('button', { name: /^save( space)?$/i })).toHaveCount(0)
	await shot(page, '390-team-member-settings')
	if (!legacy) {
		await visit(page, teamItem)
		await expect(page.getByRole('heading', { name: teamEntry.title, exact: true, level: 1 })).toBeVisible()
		await page.bringToFront()
	}
	const rejection = page.waitForResponse(
		(response) =>
			response.url().endsWith(legacy ? teamItem : shared) && [403, 404].includes(response.status()),
		{ timeout: 36_000 },
	)
	await owner.request(roster + '/reader', undefined, 'DELETE', [200, 204])
	await member.request(teamItem, undefined, 'GET', [403, 404])
	await member.request(`${shared}/images/${blob}`, undefined, 'GET', [403, 404])
	if (legacy) await visit(page, teamItem)
	await rejection
	await expect(page.getByRole('heading', { name: teamEntry.title, exact: true, level: 1 })).toHaveCount(0)
	await expect(page.getByText(originalBody, { exact: true })).toHaveCount(0)
	await expect(page.locator(`img[data-compass-image="${blob}"]`)).toHaveCount(0)
	await shot(page, '390-team-membership-revoked')
	assert.deepEqual(member.errors, [])
	await context.close()
	console.log(
		version,
		'private access denied, team member reads permitted image and writes, settings guarded and revoke confirmed',
	)
}

async function historyRevocation(owner) {
	const member = await actor('reader', 390, 844)
	const { page, context } = member
	const team = await owner.call('/teams', { name: 'Historic observations' }, 'POST', [200, 201])
	const roster = `/teams/${team.id}/members`
	await owner.request(roster, { username: 'reader' }, 'POST', [200, 201])
	const space = await owner.call(
		'/compass/spaces',
		{ title: 'Archived water marks', team_id: team.id },
		'POST',
		201,
	)
	const file = await owner.upload()
	const row = await entry(owner, space, {
		title: 'First reading from the team archive',
		content: articleContent(file),
	})
	const path = `/compass/entries/${row.id}`
	const spacePath = `/compass/spaces/${space.id}`
	await owner.call(path, { ...row, title: 'Second reading' }, 'PUT')
	const history = path + '/history?revision=1'
	await visit(page, history)
	const text = page.getByText(originalBody, { exact: true })
	const picture = page.locator(`img[data-compass-image="${file}"]`).last()
	await expect(text).toBeVisible()
	await decoded(picture)
	const photo = await picture.getAttribute('src')
	assert.match(photo, /^blob:/)
	await button(page, legacy ? 'Restore this version' : 'Restore version').click()
	const dialog = page.getByRole('dialog')
	await expect(dialog).toBeVisible()
	await owner.request(roster + '/reader', undefined, 'DELETE', [200, 204])
	const reject = page.waitForResponse(
		(response) =>
			response.request().method() === 'POST' && response.url().endsWith(path + '/revisions/1/restore'),
	)
	void reject.catch(() => {})
	let held = 0
	const release = Promise.withResolvers()
	const match = (url) => [path, spacePath].some((endpoint) => url.pathname === '/api/v2' + endpoint)
	await page.route(match, async (route) => {
		if (route.request().method() === 'GET') {
			held++
			await release.promise
		}
		return route.continue()
	})
	try {
		await button(dialog, legacy ? 'Restore version 1' : 'Confirm restore').click()
		assert.ok([403, 404].includes((await reject).status()))
		if (!legacy) {
			await expect(dialog).toHaveCount(0)
			await shot(page, '390-history-after-restore-denial')
			await expect(text).toHaveCount(0)
			await expect(picture).toHaveCount(0)
			await expect(page.getByText(space.title, { exact: true })).toHaveCount(0)
			await expect.poll(() => held).toBeGreaterThan(0)
			assert.equal(
				await page.evaluate(
					async (url) =>
						fetch(url).then(
							() => true,
							() => false,
						),
					photo,
				),
				false,
			)
			await shot(page, '390-history-cleared-during-verification')
		}
	} finally {
		release.resolve()
	}
	if (legacy) await visit(page, history)
	await expect(text).toHaveCount(0)
	await expect(picture).toHaveCount(0)
	await member.request(`${spacePath}/images/${file}`, undefined, 'GET', [403, 404])
	assert.equal((await owner.call(path)).revision, row.revision + 1)
	await shot(page, '390-history-rejected-after-revocation')
	assert.deepEqual(member.errors, [])
	await context.close()
	console.log(version, 'PASS permission removed during version confirmation, real denial and no restoration')
}

async function switchSpaces(owner) {
	const first = await actor('visitor', 320, 740)
	await visit(first.page, '/compass')
	const start = button(first.page, legacy ? 'Create my private Compass' : 'Start a private space')
	await expect(start).toBeVisible()
	assert.deepEqual((await first.call('/compass/spaces')).items, [])
	await shot(first.page, '320-compass-welcome')
	const create = first.page.waitForResponse(
		(response) => response.request().method() === 'POST' && response.url().endsWith('/api/v2/compass/spaces'),
	)
	await start.click()
	const created = await create
	assert.equal(created.status(), 201)
	const initial = await created.json()
	const firstPath = `/compass/spaces/${initial.id}`
	await expect(first.page).toHaveURL(origin + firstPath)
	assert.equal(initial.team_id ?? 0, 0)
	assert.equal(initial.theme, 'aurora')
	assert.equal((await first.call('/compass/spaces')).items.length, 1)
	await owner.request(firstPath, undefined, 'GET', [403, 404])
	const firstPrinciple = legacy
		? first.page.getByRole('link', { name: 'Write a principle', exact: true })
		: first.page.locator('.starting a').filter({ hasText: 'Principle' })
	await firstPrinciple.click()
	await expect(first.page).toHaveURL(origin + firstPath + '/write?kind=principle')
	await visit(first.page, '/compass')
	await expect(first.page).toHaveURL(origin + firstPath)
	assert.equal((await first.call('/compass/spaces')).items.length, 1)
	await first.context.close()

	const member = await actor('reader', 320, 740)
	const { page, context } = member
	const introduction = Array.from(
		{ length: 24 },
		(_, i) => `<p>Paragraph ${i + 1} of the tide preface.</p>`,
	).join('')
	const personal = await member.call(
		'/compass/spaces',
		{ title: 'Private soundings', theme: 'aurora', introduction },
		'POST',
		201,
	)
	const team = await owner.call('/teams', { name: 'Weather stations' }, 'POST', [200, 201])
	const membership = `/teams/${team.id}/members`
	await owner.request(membership, { username: 'reader' }, 'POST', [200, 201])
	const shared = await owner.call(
		'/compass/spaces',
		{ title: 'Shared sea marks', theme: 'solar', team_id: team.id },
		'POST',
		201,
	)
	const sharedPhoto = Buffer.from(
		await page.evaluate(() => {
			const canvas = document.createElement('canvas')
			canvas.width = 64
			canvas.height = 40
			const ink = canvas.getContext('2d')
			ink.fillStyle = '#c76a3d'
			ink.fillRect(0, 0, canvas.width, canvas.height)
			return canvas.toDataURL('image/png').split(',')[1]
		}),
		'base64',
	)
	const privateFile = await member.upload()
	const sharedFile = await owner.upload(sharedPhoto, 'rust-reference.png')
	const personalPath = `/compass/spaces/${personal.id}`
	const sharedPath = `/compass/spaces/${shared.id}`
	const personalImage = `${personalPath}/images/${privateFile}`
	const sharedImage = `${sharedPath}/images/${sharedFile}`
	await member.call(personalPath, { ...personal, background_file_id: privateFile }, 'PUT')
	await owner.call(sharedPath, { ...shared, background_file_id: sharedFile }, 'PUT')
	await entry(owner, shared, { title: 'Team depth chart', content: articleContent(sharedFile) })
	await entry(member, personal, { title: 'Private depth chart', content: articleContent(privateFile) })
	await owner.request(personalImage, undefined, 'GET', [403, 404])
	await member.request(`${personalPath}/images/${sharedFile}`, undefined, 'GET', [403, 404])
	const authorized = await member.request(sharedImage)
	assert.deepEqual(await authorized.body(), sharedPhoto)
	const tag = authorized.headers().etag

	const poster = page.locator(legacy ? '.compass-sky-header .compass-backdrop__image' : '.poster img').first()
	const title = (name) => page.getByRole('heading', { name, exact: true, level: 1 })
	const choose = async (target) => {
		if (legacy) await button(page, 'Switch space').click()
		else await page.locator('.cs-browse').click()
		const picker = legacy
			? page.locator('.compass-switcher__menu')
			: page.getByRole('dialog', { name: 'My spaces' })
		await expect(picker.locator('[aria-current="page"]')).toHaveCount(1)
		await picker.getByRole(legacy ? 'link' : 'button', { name: new RegExp('^' + target.title) }).click()
	}
	const checkPoster = async (space, expected) => {
		await expect(title(space.title)).toBeVisible()
		await decoded(poster)
		const image = await poster.evaluate(async (img) => {
			const response = await fetch(img.src)
			return {
				type: response.headers.get('content-type'),
				bytes: [...new Uint8Array(await response.arrayBuffer())],
			}
		})
		assert.equal(image.type, 'image/png')
		assert.deepEqual(Buffer.from(image.bytes), expected)
		return poster.getAttribute('src')
	}

	await visit(page, '/compass')
	await expect(page).toHaveURL(origin + personalPath)
	const privateBlob = await checkPoster(personal, seedImage)
	await shot(page, '320-personal-space-cover')
	const preface = legacy ? page.getByRole('region', { name: 'Preface' }) : page.locator('details.preface')
	const reveal = legacy ? button(preface, 'Read the whole preface') : preface.locator('summary')
	const folded = (await preface.boundingBox()).height
	await reveal.click()
	await expect(preface.getByText('Paragraph 24 of the tide preface.', { exact: true })).toBeVisible()
	await expect.poll(async () => (await preface.boundingBox()).height).toBeGreaterThan(folded * 1.5)
	await shot(page, '320-long-preface-expanded')
	await (legacy ? button(preface, 'Collapse') : reveal).click()
	await expect.poll(async () => (await preface.boundingBox()).height).toBeLessThan(folded * 1.2)
	const firstDocument = await page.evaluate(() => performance.timeOrigin)
	const delayed = Promise.withResolvers()
	void delayed.promise.catch(() => {})
	const release = Promise.withResolvers()
	const replied = Promise.withResolvers()
	const mediaURL = origin + '/api/v2' + sharedImage
	await page.route(
		mediaURL,
		async (route) => {
			try {
				const response = await route.fetch()
				delayed.resolve(response.status())
				await release.promise
				await route.fulfill({ response }).catch(() => {})
			} catch (error) {
				delayed.reject(error)
			} finally {
				replied.resolve()
			}
		},
		{ times: 1 },
	)
	try {
		await choose(shared)
		await expect(title(shared.title)).toBeVisible()
		await expect
			.poll(async () => ((await poster.count()) ? poster.getAttribute('src') : null))
			.not.toBe(privateBlob)
		assert.equal(await Promise.race([delayed.promise, page.waitForTimeout(10000).then(() => 0)]), 200)
		await choose(personal)
		await checkPoster(personal, seedImage)
	} finally {
		release.resolve()
	}
	await replied.promise
	await checkPoster(personal, seedImage)
	assert.equal(await page.evaluate(() => performance.timeOrigin), firstDocument)
	await choose(shared)
	const sharedBlob = await checkPoster(shared, sharedPhoto)
	await shot(page, '320-shared-space-cover')
	await choose(personal)
	await checkPoster(personal, seedImage)
	const expired = await page.evaluate(async (url) => {
		try {
			await fetch(url)
			return false
		} catch {
			return true
		}
	}, sharedBlob)
	assert.ok(expired, 'the previous space no longer exposes its object URL')
	await choose(shared)
	await checkPoster(shared, sharedPhoto)
	await visit(page, '/compass')
	await expect(page).toHaveURL(origin + sharedPath)
	await checkPoster(shared, sharedPhoto)
	await owner.request(membership + '/reader', undefined, 'DELETE', [200, 204])
	await member.request(sharedImage, undefined, 'GET', [403, 404], tag ? { 'If-None-Match': tag } : {})
	await member.request(sharedPath, undefined, 'GET', [403, 404])
	await visit(page, '/compass')
	await expect(page).toHaveURL(origin + personalPath)
	await checkPoster(personal, seedImage)
	await expect(title(shared.title)).toHaveCount(0)
	await shot(page, '320-personal-cover-after-revocation')
	assert.deepEqual(member.errors, [])
	await context.close()
	await owner.context.close()
	console.log(
		version,
		'one private first space, preface disclosure, current space cover, and revoked membership tested',
	)
}

async function media(owner) {
	const { page, context } = owner
	const { path, space, blob } = await illustration(owner)
	await visit(page, path + '/settings')
	const section = legacy ? page.getByRole('group', { name: 'Background image' }) : page.locator('.preview')
	await button(section, legacy ? 'From Drive' : 'Choose from Drive').click()
	const select = page.getByRole('dialog', { name: 'Choose from Drive', exact: true })
	const file = legacy
		? button(select.locator('.drive-card').filter({ hasText: 'blue-reference.png' }), 'Choose from Drive')
		: select.getByRole('button', { name: /blue-reference\.png/ })
	await file.click()
	await expect(select).toBeHidden()
	const focusControl = legacy
		? page.locator('.compass-focus__frame')
		: page.getByRole('button', { name: /Focal point/ })
	await decoded(focusControl.locator('img'))
	if (!legacy) {
		const bounds = await focusControl.boundingBox()
		assert.ok(bounds)
		await focusControl.locator('img').tap({ position: { x: bounds.width * 0.75, y: bounds.height * 0.25 } })
		await expect(focusControl).toHaveAccessibleName(/7[45]% across, 2[45]% down/)
	}
	await focusControl.focus()
	await page.keyboard.press('Home')
	await page.keyboard.press('ArrowRight')
	await expect(focusControl).toHaveAttribute('aria-label', /55% across, 50% down/)
	const save = legacy ? button(page.locator('.compass-settings-form'), 'Save') : button(page, 'Save space')
	const write = async () => {
		const changed = page.waitForResponse(
			(response) => response.request().method() === 'PUT' && response.url().endsWith(path),
		)
		await save.click()
		assert.equal((await changed).status(), 200)
		await expect(page).toHaveURL(origin + path + '/settings')
	}
	await write()
	await page.reload()
	await expect(focusControl).toHaveAttribute('aria-label', /55% across, 50% down/)
	const saved = await owner.call(path)
	assert.equal(saved.background_file_id, blob)
	assert.equal(saved.background_focus_x, 55)
	assert.equal(saved.background_focus_y, 50)
	await shot(page, '390-background-saved')
	await button(section, legacy ? 'Back to the theme sky' : 'Remove background').click()
	await write()
	await page.reload()
	await expect(focusControl).toHaveCount(0)
	const cleared = await owner.call(path)
	assert.equal(cleared.theme, space.theme)
	assert.ok(!cleared.background_file_id)
	assert.deepEqual(await (await owner.request(`/drive/files/${blob}/download`)).body(), seedImage)
	await shot(page, '390-background-cleared')
	const name = page.getByRole('textbox', { name: legacy ? 'Name' : 'Space name', exact: true })
	await name.fill('The title in this window')
	await owner.call(path, { ...cleared, title: 'The current server title' }, 'PUT')
	const conflict = page.waitForResponse(
		(response) => response.request().method() === 'PUT' && response.url().endsWith(path),
	)
	await save.click()
	assert.equal((await conflict).status(), 409)
	await expect(name).toHaveValue('The title in this window')
	await button(page, legacy ? 'Use the latest' : 'Use latest').click()
	await expect(name).toHaveValue('The current server title')
	if (legacy) await expect(save).toHaveAttribute('aria-disabled', 'true')
	else await expect(save).toBeDisabled()
	await visit(page, path + '/write')
	const title = page.getByRole('textbox', { name: legacy ? 'Title' : 'Entry title', exact: true })
	await title.fill('Two images from one upload choice')
	const samples = await page.evaluate(() => {
		const canvas = document.createElement('canvas')
		canvas.width = 96
		canvas.height = 64
		const painter = canvas.getContext('2d')
		return ['#1a4d7d', '#a8402a'].map((color) => {
			painter.fillStyle = color
			painter.fillRect(0, 0, canvas.width, canvas.height)
			return canvas.toDataURL('image/png').split(',')[1]
		})
	})
	const intake = page.locator(
		legacy ? '.compass-desk__media input[type=file]' : '.cs-writing input[type=file]',
	)
	const filesToUpload = samples.map((bytes, i) => ({
		name: `breakwater-${i + 1}.png`,
		mimeType: 'image/png',
		buffer: Buffer.from(bytes, 'base64'),
	}))
	if (legacy) await intake.setInputFiles(filesToUpload)
	else {
		// A real user can open the OS picker only when the editor has a
		// selection to insert into. setInputFiles alone bypasses disabled.
		await expect(intake).toBeEnabled()
		const [picker] = await Promise.all([
			page.waitForEvent('filechooser'),
			page.locator('.cs-writing label:has(input[type=file])').first().click(),
		])
		assert.ok(picker.isMultiple())
		await picker.setFiles(filesToUpload)
	}
	const upload = page.getByRole('dialog', {
		name: legacy ? 'Choose how to upload images' : 'Upload to Drive',
	})
	await expect(upload.getByRole('listitem')).toHaveCount(2)
	await upload.getByLabel(legacy ? 'Compress to WebP before uploading' : 'Convert to WebP').check()
	await shot(page, '390-upload-one-choice')
	await button(upload, legacy ? 'Upload images' : 'Start upload').click()
	if (!legacy) {
		await expect(upload.getByRole('status')).toContainText('Uploaded 2 / 2')
		await button(upload, 'Done').click()
	}
	await expect(upload).toBeHidden()
	const photos = page.locator('.ProseMirror img')
	await expect(photos).toHaveCount(2)
	for (const image of await photos.all()) await decoded(image)
	const creation = page.waitForResponse((response) =>
		compassCreateRequest(response.request(), '/api/v2' + path + '/entries', legacy),
	)
	await (legacy ? page.locator('.compass-desk__save') : button(page, 'Save')).click()
	const created = await creation
	assert.equal(created.status(), 201)
	const row = await created.json()
	const item = `/compass/entries/${row.id}`
	const article = await owner.call(item)
	const ids = [
		...new Set([...article.content.matchAll(/data-compass-image="(\d+)"/g)].map((match) => match[1])),
	]
	assert.equal(ids.length, 2)
	const files = []
	for (const id of ids) {
		const response = await owner.request(`${path}/images/${id}`)
		assert.match(response.headers()['content-type'], /^image\/webp/)
		files.push(await response.body())
	}
	assert.ok(!files[0].equals(files[1]))
	await visit(page, item)
	await expect(page.getByRole('heading', { name: article.title, exact: true, level: 1 })).toBeVisible()
	for (const id of ids) await decoded(page.locator(`img[data-compass-image="${id}"]`))
	await shot(page, '390-reader-two-webp')
	assert.match(await exportWithImages(page, 'two-images', files, 'webp'), /Two images from one upload choice/)
	assert.deepEqual(owner.errors, [])
	await context.close()
	console.log(
		version,
		'Drive background focal point and clear persist, two WebP transfers, ZIP references and image bytes match',
	)
}

try {
	const viewport = {
		'core-chain': [320, 844],
		'create-receipt': [320, 844],
		'create-media-receipt': [320, 844],
		'writer-image-replacement': [320, 844],
		'writer-image-recovery': [320, 844],
		'library-paths': [320, 844],
		'library-tails': [1440, 900],
		'reader-links': [1440, 900],
		'visual-root': [1280, 900],
	}[suite] ?? [390, 844]
	const owner = await actor('mapper', ...viewport)
	const journey = { legacy, expect, button, entry, shot, visit, decoded, actor, password, output }
	const check = {
		contrast,
		editing,
		'first-draft': firstDraft,
		'writer-limits': writerLimits,
		'space-switch': switchSpaces,
		'markdown-export': (person) => markdownJourney(person, journey),
		'export-access': (person) => exportAccess(person, journey),
		'team-settings': (person) => teamSettingsJourney(person, journey),
		media,
		permissions,
		'history-revocation': historyRevocation,
		library: (person) => libraryJourney(person, journey),
		'library-recovery': (person) => libraryRecoveryJourney(person, journey),
		'library-navigation': (person) => libraryNavigation(person, journey),
		'writer-touch': (person) => writerTouch(person, journey),
		'writer-details': (person) => writerDetails(person, journey),
		'writer-scope': (person) => writerScope(person, journey),
		'writer-image-replacement': (person) => imageReplacement(person, journey),
		'writer-image-recovery': (person) => imageRecovery(person, journey),
		'writer-receipt': (person) => writerReceipt(person, journey),
		'create-receipt': (person) => createReceipt(person, journey),
		'create-media-receipt': (person) => createMediaReceipt(person, journey),
		'writer-focus': (person) => writerFocus(person, journey),
		'writer-tags': (person) => editTags(person, journey),
		'reader-links': (person) => readerLinks(person, journey),
		'reader-delete-race': (person) => readerDeleteRace(person, journey),
		'core-chain': (person) => coreChain(person, journey),
		'visual-root': (person) => visualRoot(person, journey),
		'active-reader-access': (person) => activeReaderAccess(person, journey),
		'active-writer-access': (person) => activeWriterAccess(person, journey),
		'locked-space-scope': (person) => lockedSpaceScope(person, journey),
		'history-pages': (person) => historyPages(person, journey),
		'library-restore': (person) => libraryRestore(person, journey),
		'library-paths': (person) => libraryPaths(person, journey),
		'library-tails': (person) => libraryTails(person, journey),
		'library-paths-access': (person) => privateArchive(person, journey),
		'settings-guard': (person) => settingsGuard(person, journey),
		'team-contribution': (person) => teamContribution(person, journey),
		'reader-continuity': (person) => readerContinuity(person, journey),
		'history-navigation': (person) => historyNavigation(person, journey),
		reader: (person) => readerJourney(person, journey),
		drafts: (person) => draftJourney(person, journey),
		'orphan-draft': (person) => orphanDraftJourney(person, journey),
		recovery: (person) => recoveryJourney(person, journey),
		'version-conflict': (person) => versionConflictJourney(person, journey),
		settings: (person) => settingsJourney(person, journey),
		'settings-conflict': (person) => settingsConflictJourney(person, journey),
		identity: (person) => identityJourney(person, journey),
	}[suite]
	assert.ok(check)
	try {
		await check(owner)
	} catch (error) {
		await shot(owner.page, 'failure').catch(() => {})
		throw error
	}
} finally {
	await browser.close()
}
