import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect as baseExpect } from '@playwright/test'
import { api, base, browser, chats, engine, english, evidence, login, sameOrigin, users } from './arona-flow-lab.mjs'

const expect = baseExpect.configure({ timeout: 14_000 })
const variant = process.env.ARONA_HISTORY_MODE
const width = Number(process.env.ARONA_HISTORY_WIDTH)
assert.ok(['window', 'legacy', 'rolled-back', 'rolled-back-after-open'].includes(variant))
const startsWindowed = variant === 'window' || variant === 'rolled-back-after-open'
assert.ok([390, 1366].includes(width))
const mobile = width === 390
const context = await browser.newContext({
	baseURL: base, locale: 'en', viewport: { width, height: mobile ? 844 : 900 },
	isMobile: mobile && engine !== 'firefox', hasTouch: mobile, serviceWorkers: 'block',
})
const ownerApi = await browser.newContext({ baseURL: base, serviceWorkers: 'block' })
const otherApi = await browser.newContext({ baseURL: base, serviceWorkers: 'block' })
const page = await context.newPage()
page.setDefaultTimeout(14_000)
const problems = []
const phases = []
const reads = []
const assetFailures = []
const chat = (index) => '018cf7ac-cee6-798d-9888-' + String(index).padStart(12, '0')
const path = (index, suffix = '') => chats + '/' + chat(index) + suffix
const title = (index) => 'Atlas ' + index
const landing = (index) => '/ai?chat=' + chat(index)
const btn = (label, scope = page) => scope.getByRole('button', { name: label, exact: true })
const viewport = page.getByRole('region', { name: 'Conversation transcript', exact: true })
const turn = (round) => viewport.locator('article[data-index="' + (round - 1) + '"]')
const reader = page.locator('.ar-reader')
const composer = page.locator('.ar-composer textarea')
const dialog = page.locator('dialog[open]').last()
const cap = page.locator('.ar-waiting').filter({ hasText: 'reached its turn limit' })
const transcriptLazy = process.env.ARONA_TRANSCRIPT_LAZY_REGRESSION === '1'
let releaseTranscript = () => {}
const detail = (look, index, ending) => {
	const url = new URL(look.url())
	return url.pathname === path(index, ending)
}
const pathFrom = (url, index, ending = '') => url.pathname === path(index, ending)

page.on('pageerror', (error) => problems.push(error.name))
page.on('requestfailed', (request) => {
	if (!['script', 'stylesheet'].includes(request.resourceType())) return
	assetFailures.push({ file: new URL(request.url()).pathname.split('/').at(-1), failure: request.failure()?.errorText })
})
page.on('response', (response) => {
	if (response.status() < 400 || !['script', 'stylesheet'].includes(response.request().resourceType())) return
	assetFailures.push({ file: new URL(response.url()).pathname.split('/').at(-1), status: response.status() })
})
page.on('request', (request) => {
	if (request.method() !== 'GET') return
	const url = new URL(request.url())
	const match = /^\/api\/v2\/ai\/conversations\/([a-f0-9-]+)(\/history-window)?$/.exec(url.pathname)
	if (match) reads.push([match[1], match[2] ? 'window' : 'full', url.searchParams.get('start')])
})
const count = (index, kind) => reads.filter(([id, type]) => id === chat(index) && (!kind || type === kind)).length
function waitResponse(predicate) {
	const pending = page.waitForResponse(predicate)
	void pending.catch(() => undefined)
	return pending
}
function waitJSON(predicate, statuses) {
	const pending = waitResponse(predicate).then((response) => call(response, statuses))
	void pending.catch(() => undefined)
	return pending
}

async function stage(name, details = {}) {
	phases.push({ name, ...details })
	await writeFile(join(evidence, 'checks.json'), JSON.stringify({ width, engine, variant, phases }, null, 2) + '\n')
}
async function signIn(user) {
	await page.locator('input[autocomplete=username]').fill(user.username)
	await page.locator('#password').fill(user.password)
	await page.locator('button[type=submit]').click()
	await expect(page.locator('input[autocomplete=username]')).toBeHidden()
}
async function select(index) {
	const directory = page.getByRole('complementary', { name: 'Conversations', exact: true })
	await expect(btn('Conversation history')).toBeVisible()
	if (!(await directory.isVisible())) await btn('Conversation history').click()
	await directory.locator('a[title="' + title(index) + '"]').click()
	await expect(page).toHaveURL(base + landing(index))
	await expect(page.locator('.ar-title')).toContainText(title(index))
}
async function reloadReader() {
	await page.reload()
	const issue = page.getByText('Could not open this page', { exact: true })
	const name = page.locator('.ar-title')
	await expect(issue.or(name).first()).toBeVisible()
	if (await issue.isVisible()) {
		await stage('new document surfaced a module failure; using the visible Reload this page button', { assetFailures })
		await btn('Reload this page').click()
	}
	await expect(name).toBeVisible()
}
async function visible(round) {
	await expect(turn(round)).toContainText('第 ' + round + ' 次近岸观测')
	await onscreen(round)
}
async function onscreen(round) {
	await expect.poll(() => turn(round).evaluate((row) => {
		const box = row.getBoundingClientRect()
		const camera = row.closest('.ar-viewport').getBoundingClientRect()
		return box.bottom > camera.top && box.top < camera.bottom
	})).toBe(true)
}
async function jump(round) {
	await btn('Jump to turn').click()
	await page.getByRole('spinbutton', { name: 'Turn number' }).fill(String(round))
	await btn('Go', reader).click()
}
async function call(response, statuses = [200]) {
	assert.ok(statuses.includes(response.status()), JSON.stringify({ path: new URL(response.url()).pathname, status: response.status() }))
	return response.json()
}

try {
	await sameOrigin(context, problems)
	for (const user of users) await english(page, user.uid)
	const owner = await login(ownerApi, users[0])
	const other = await login(otherApi, users[1])
	const feature = await call(await ownerApi.request.get(api + '/info', { headers: owner }))
	assert.equal(feature.conversation_history_window === true, variant !== 'legacy')
	if (variant === 'rolled-back') {
		await page.route((url) => pathFrom(url, 1, '/history-window'), (route) =>
			route.fulfill({ status: 404, json: { message: 'Not Found' } }), { times: 1 })
	}
	await page.goto('/ai')
	await signIn(users[0])
	const initialPath = startsWindowed ? '/history-window' : ''
	const firstReply = (response) => detail(response, 1, initialPath) && response.ok()
	const initialRead = variant === 'window' ? waitJSON(firstReply) : waitResponse(firstReply)
	const initialBadge = variant === 'window'
		? waitJSON((response) => detail(response, 1, '/read') && response.ok())
		: undefined
	await select(1)
	const first = await initialRead
	const initial = variant === 'window'
		? first
		: await call(await ownerApi.request.get(path(1, initialPath), { headers: owner }))
	await visible(1000)
	assert.equal(count(1, 'full'), startsWindowed ? 0 : 1)
	assert.equal(count(1, 'window'), variant === 'legacy' ? 0 : 1)
	await expect(btn('Jump to turn')).toContainText('/ 1000')
	assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), true)
	if (variant !== 'window') {
		if (variant === 'rolled-back-after-open') {
			assert.equal(initial.conversation.turns.length, 16)
			await page.route(
				(url) => pathFrom(url, 1, '/history-window') && url.searchParams.get('start') === '0',
				(route) => route.fulfill({ status: 405, json: { message: 'Method Not Allowed' } }),
				{ times: 1 },
			)
			const full = waitResponse((response) => detail(response, 1, '') && response.ok())
			await btn('First turn').click()
			await visible(1)
			assert.equal((await full).status(), 200)
			assert.equal(count(1, 'window'), 2)
		} else {
			assert.equal(initial.turns.length, 1000)
			await btn('First turn').click()
			await visible(1)
			assert.equal(count(1, 'window'), variant === 'legacy' ? 0 : 1)
		}
		await btn('Latest turn').click()
		await visible(1000)
		assert.equal(count(1, 'full'), 1)
		await stage('complete canonical fallback', { windowReads: count(1, 'window'), fullReads: count(1, 'full') })
	} else {
		assert.equal(initial.mode, 'window')
		assert.equal(initial.total_turns, 1000)
		assert.equal(initial.start, 984)
		assert.equal(initial.conversation.turns.length, 16)
		assert.equal(initial.conversation.unread, true)
		assert.ok(!JSON.stringify(initial).includes('window-private-context-do-not-project'), 'private context in window')
		assert.equal(initial.conversation.turns[0].result.system_prompt, 'fixture-preview-prompts')
		await viewport.press('End')
		const ack = await initialBadge
		assert.equal(ack.latest_reply_id, initial.conversation.latest_reply_id)
		assert.equal(ack.unread, false)
		const afterAck = await call(await ownerApi.request.get(path(1, '/history-window'), { headers: owner }))
		assert.equal(afterAck.revision, initial.revision)
		assert.equal(afterAck.conversation.unread, false)
		await stage('16 newest turns; only the real visible reply acknowledges unread', {
			turns: initial.total_turns, windowBytes: Buffer.byteLength(JSON.stringify(initial)),
		})
		await expect(cap).toContainText('Branch from an earlier turn')
		await expect(btn('New chat', cap)).toBeVisible()
		await expect(composer).toHaveCount(0)
		await page.screenshot({ path: join(evidence, 'latest.png') })

		await jump(501)
		await visible(501)
		await expect(btn('Jump to turn')).toContainText('/ 1000')
		await stage('absolute jump into the middle')

		// Track the original article through the first prepend. A final sample
		// alone misses a row being discarded and then restored a frame later.
		const older = waitJSON((response) =>
			detail(response, 1, '/history-window') && new URL(response.url()).searchParams.get('start') === '480',
		)
		const anchor = await turn(501).evaluateHandle((row) => {
			const viewport = row.closest('.ar-viewport')
			const top = () => row.getBoundingClientRect().top - viewport.getBoundingClientRect().top
			const initial = top()
			const observation = { frames: 0, detached: false, drift: 0 }
			let frame
			function sample() {
				observation.frames++
				if (!row.isConnected) observation.detached = true
				else observation.drift = Math.max(observation.drift, Math.abs(top() - initial))
				frame = requestAnimationFrame(sample)
			}
			sample()
			return () => {
				cancelAnimationFrame(frame)
				return observation
			}
		})
		await btn('Older').click()
		assert.equal((await older).start, 480)
		await expect(turn(501)).toHaveAttribute('data-window-index', '20')
		await visible(501)
		const position = await anchor.evaluate(async (stop) => {
			await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
			return stop()
		})
		await anchor.dispose()
		assert.equal(position.detached, false, 'older fragment discarded the reading row')
		assert.ok(position.drift <= 10, 'older fragment shifted the visible anchor by ' + position.drift)
		await stage('adjacent page kept the visible position', { anchorDrift: position.drift, frames: position.frames })

		// One deliberately rejected GET must leave the published copy in
		// place and offer the same range for a manual retry.
		let drops = 0
		await page.route(
			(url) => pathFrom(url, 1, '/history-window') && url.searchParams.get('start') === '0',
			(route) => {
				drops++
				return route.fulfill({ status: 503, json: { message: 'Synthetic temporary outage' } })
			},
			{ times: 1 },
		)
		await btn('First turn').click()
		await expect(reader.getByRole('status')).toContainText('History could not be loaded.')
		await visible(501)
		await btn('Retry', reader).click()
		await visible(1)
		assert.equal(drops, 1)
		await btn('Latest turn').click()
		await visible(1000)
		await stage('503 preserves the readable segment; one explicit retry succeeds')

		if (engine !== 'chromium') {
			const readStart = reads.length
			const target = (request) => detail(request, 1, '/history-window')
				&& new URL(request.url()).searchParams.get('start') === '80'
			const attempts = () => reads.slice(readStart)
				.filter(([id, kind, start]) => id === chat(1) && kind === 'window' && start === '80').length
			await context.setOffline(true)
			try {
				const lost = page.waitForEvent('requestfailed', target)
				void lost.catch(() => undefined)
				await jump(81)
				await lost
				await expect(reader.getByRole('status')).toContainText('History could not be loaded.')
				await visible(1000)
				await expect(btn('Retry', reader)).toBeVisible()
				assert.equal(attempts(), 1)
			} finally {
				await context.setOffline(false)
			}
			const regained = waitResponse((response) => target(response) && response.ok())
			await btn('Retry', reader).click()
			await regained
			try {
				await visible(81)
			} catch (error) {
				console.error('Offline retry windows', reads.slice(readStart).map(([, , start]) => start),
					await viewport.evaluate((view) => ({
						top: view.scrollTop,
						rows: [...view.querySelectorAll('article[data-index]')].map((row) =>
							[row.dataset.index, row.getBoundingClientRect().top]),
					})))
				throw error
			}
			assert.equal(attempts(), 2)
			assert.equal(count(1, 'full'), 0)
			const previous = () => reads.slice(readStart)
				.filter(([id, kind, start]) => id === chat(1) && kind === 'window' && start === '64').length
			await expect(turn(81)).toHaveAttribute('data-window-index', '0')
			assert.equal(previous(), 0, 'a successful jump must not request the preceding fragment')
			await stage('the browser went offline; the original window stayed visible and one manual retry reached the server', {
				windowStarts: reads.slice(readStart).filter(([id, kind]) => id === chat(1) && kind === 'window').map(([, , start]) => start),
			})
			await viewport.evaluate((view) => view.scrollTo({ top: 154, behavior: 'instant' }))
			await expect.poll(() => viewport.evaluate((view) => view.scrollTop)).toBeGreaterThan(100)
			const earlier = waitResponse((r) => detail(r, 1, '/history-window')
				&& new URL(r.url()).searchParams.get('start') === '64')
			await viewport.evaluate((view) => view.scrollTo({ top: 41, behavior: 'instant' }))
			assert.equal((await earlier).status(), 200)
			await expect(turn(81)).toHaveAttribute('data-window-index', '16')
			await visible(81)
			assert.equal(previous(), 1)
			await stage('scrolling up from inside the segment requests the preceding fragment just once')
		}

		// A real edit by the same authorized account changes the generation,
		// while this browser's transcript has not received a focus event.
		const upload = await ownerApi.request.post(path(1, '/attachments'), {
			headers: owner, multipart: { file: {
				name: 'window-epoch.txt', mimeType: 'text/plain', buffer: Buffer.from('local synthetic fixture'),
			} },
		})
		await call(upload, [200, 201])
		const changed = await call(await ownerApi.request.get(path(1, '/history-window'), { headers: owner }))
		assert.notEqual(changed.revision, initial.revision)
		const conflict = waitResponse((response) => detail(response, 1, '/history-window') && response.status() === 409)
		await jump(720)
		await conflict
		await visible(720)
		await expect(page.locator('.ar-draft')).toContainText('window-epoch.txt')
		assert.equal(count(1, 'full'), 0)
		await stage('real draft attachment changes the revision; retry uses the real new revision')

		// Export reads the full record on the protected export path; the
		// partial records displayed in the reader are not used as export data.
		await btn('Manage conversation').click()
		await btn('Export', dialog).click()
		const download = page.waitForEvent('download')
		const exportResponse = engine === 'chromium' ? undefined
			: waitResponse((response) => detail(response, 1, '/export'))
		await btn('JSON', dialog).click()
		const file = await download
		if (exportResponse) assert.equal((await exportResponse).status(), 200)
		const fullExport = JSON.parse(await readFile(await file.path(), 'utf8'))
		assert.equal(fullExport.turns.length, 1000)
		assert.match(fullExport.turns[0].prompt, /第 1 次近岸观测/)
		assert.match(fullExport.turns.at(-1).prompt, /第 1000 次近岸观测/)
		assert.equal(count(1, 'full'), 0)
		await expect(dialog).toHaveCount(0)
		await stage('explicit JSON export contains every original turn')

		const heldAt = Promise.withResolvers()
		const release = Promise.withResolvers()
		await page.route(
			(url) => pathFrom(url, 1, '/history-window') && url.searchParams.get('start') === '0',
			async (route) => {
				const response = await route.fetch()
				assert.equal(response.status(), 200)
				heldAt.resolve()
				await release.promise
				await route.fulfill({ response }).catch(() => undefined)
			},
			{ times: 1 },
		)
		try {
			await btn('First turn').click()
			await heldAt.promise
			await select(2)
		} finally {
			release.resolve()
		}
		await visible(1000)
		await expect(turn(1000)).toContainText('站点 00002')
		await expect(viewport).not.toContainText('站点 00001')
		assert.equal(count(2), 1)
		await stage('late authorized request does not cross into another conversation')

		await btn('First turn').click()
		await visible(1)
		const fork = waitJSON((response) => detail(response, 2, '/fork') && response.ok(), [200, 201])
		await btn('Branch from here', turn(1)).click()
		const branch = await fork
		await expect(page).toHaveURL(new RegExp('[?]chat=' + branch.id + '$'))
		await visible(1)
		await expect(btn('Jump to turn')).toHaveCount(0)
		const branchDetails = await call(await ownerApi.request.get(chats + '/' + branch.id, { headers: owner }))
		assert.equal(branchDetails.turns.length, 1)
		assert.equal(branchDetails.parent_id, chat(2))
		assert.equal(branchDetails.parent_turn_id, branchDetails.turns[0].id)
		assert.equal(count(2, 'full'), 0)
		await stage('a real branch from the first historic turn opens its own full conversation')

		for (const [index, rounds] of [[3, 3], [4, 0], [5, 200], [7, 199]]) {
			const fresh = waitJSON((response) => detail(response, index, '/history-window') && response.ok())
			await select(index)
			const current = await fresh
			assert.equal(current.mode, 'full')
			assert.equal(current.start, 0)
			assert.equal(current.revision, '')
			assert.equal(current.conversation.turns.length, rounds)
			assert.equal(count(index, 'full'), 0)
		}
		await stage('empty, short, 199-turn, and incomplete records use the complete path in one request')

		const directory = page.getByRole('complementary', { name: 'Conversations', exact: true })
		if (!(await directory.isVisible())) await btn('Conversation history').click()
		await directory.locator('a[href="' + '/ai?chat=' + branch.id + '"]').click()
		await visible(1)
		await composer.fill('First visit draft.')
		await btn('Send').click()
		await expect(turn(2)).toContainText('The first chat reply is ready.')
		await expect(composer).toHaveValue('')
		await reloadReader()
		await expect(turn(2)).toContainText('The first chat reply is ready.')
		await expect(btn('Jump to turn')).toContainText('/ 2')
		await stage('the short branch accepts a real send and the reply survives a cold revisit')

		await select(6)
		await expect(turn(200)).toContainText('window compact checkpoint')
		await expect(cap).toContainText('Branch from an earlier turn')
		await expect(btn('New chat', cap)).toBeVisible()
		await expect(composer).toHaveCount(0)
		const summaryAnchor = mobile ? 200 : 150
		if (mobile) await viewport.press('End')
		else await jump(summaryAnchor)
		await onscreen(summaryAnchor)
		const beforeCompact = await call(await ownerApi.request.get(path(6, '/history-window'), { headers: owner }))
		assert.equal(beforeCompact.mode, 'window')
		assert.equal(beforeCompact.total_turns, 200)
		assert.equal(count(6, 'full'), 0)
		await page.route((url) => pathFrom(url, 6), (route) =>
			route.fulfill({ status: 503, json: { message: 'Synthetic temporary outage' } }), { times: 1 })
		let compactPosts = 0
		page.on('request', (request) => {
			if (request.method() === 'POST' && detail(request, 6, '/compact')) compactPosts++
		})
		async function startCompaction() {
			await btn('Summary and model', cap).click()
			const summary = dialog.locator('summary').filter({ hasText: 'Compact conversation' })
			if (!(await summary.evaluate((node) => node.parentElement.open))) await summary.click()
			await btn('Start summary', dialog).click()
		}
		await startCompaction()
		await expect(page.getByText('The full conversation could not be loaded. The action was not sent. Try again.')).toBeVisible()
		assert.equal(compactPosts, 0)
		await onscreen(summaryAnchor)
		const control = process.env.ARONA_HISTORY_CONTROL
		assert.ok(control?.endsWith('/peer/mode'))
		const compacted = waitResponse((response) => detail(response, 6, '/compact') && response.ok())
		await startCompaction()
		await compacted
		const progress = page.getByRole('status').filter({ hasText: 'Summarizing context' })
		await expect(progress).toBeVisible()
		await onscreen(summaryAnchor)
		const active = await call(await ownerApi.request.get(path(6, '/history-window'), { headers: owner }))
		assert.equal(active.mode, 'full')
		assert.equal(active.conversation.compacting, true)
		assert.equal(active.conversation.turns.length, 200)
		await writeFile(control, 'release-summary')
		await expect(cap).toBeVisible()
		await expect(progress).toBeHidden()
		await onscreen(summaryAnchor)
		assert.equal(compactPosts, 1)
		let transcriptRequests = 0
		if (transcriptLazy) {
			const held = Promise.withResolvers()
			releaseTranscript = held.resolve
			await page.route((url) => /^\/assets\/Transcript-[\w-]{8}\.js$/.test(url.pathname), async (route) => {
				transcriptRequests++
				await held.promise
				await route.continue()
			}, { times: 1 })
		}
		const reopened = waitJSON((response) => detail(response, 6, '/history-window') && response.ok())
		await reloadReader()
		const afterCompact = await reopened
		if (transcriptLazy) {
			await expect.poll(() => transcriptRequests).toBe(1)
			await expect(turn(200)).toHaveCount(0)
		} else {
			await expect(turn(200)).toContainText('window compact checkpoint')
		}
		await btn('Manage conversation').click()
		await btn('Details', dialog).click()
		if (afterCompact.mode === 'window') await btn('Load all original receipts', dialog).click()
		await dialog.locator('[data-compaction] summary').click()
		await expect(dialog.locator('[data-compaction-outcome]')).toContainText('Through turn 200')
		await expect(dialog).toContainText('The 200 synthetic checkpoints remain available')
		if (transcriptLazy) {
			await dialog.getByRole('button', { name: /Check turn 150/ }).click()
			await expect(dialog).toHaveCount(0)
			releaseTranscript()
			await onscreen(150)
			await expect(viewport).toBeFocused()
			await stage('receipt chosen before the transcript module arrived still opens its original turn and restores focus')
		}
		await stage('200-turn cap preserved; real compaction uses one write, active reopening is complete, receipts remain readable', {
			afterCompaction: afterCompact.mode, retainedTurn: summaryAnchor,
		})

		// Both routes independently enforce ownership, even with a revision
		// observed in the primary account before this secondary login.
		const protectedReads = [
			['', ''],
			['/history-window', ''],
			['/history-window', '?start=0&limit=16&revision=' + changed.revision],
		]
		if (engine !== 'chromium') protectedReads.push(['/export', '?format=json'])
		for (const [suffix, query] of protectedReads) {
			const denied = await otherApi.request.get(path(1, suffix) + query, { headers: other })
			assert.ok([403, 404].includes(denied.status()))
			assert.doesNotMatch(await denied.text(), /window-epoch|近岸观测/)
		}
		await stage('independent authorization on the complete record, initial window, and continuation')
		if (engine !== 'chromium') await stage('another account cannot export the observed conversation')
	}
	assert.deepEqual(problems, [])
} catch (error) {
	await page.screenshot({ path: join(evidence, 'failure.png') }).catch(() => undefined)
	throw error
} finally {
	releaseTranscript()
	await writeFile(join(evidence, 'web-assets.json'), JSON.stringify(assetFailures, null, 2) + '\n')
	await browser.close()
}
