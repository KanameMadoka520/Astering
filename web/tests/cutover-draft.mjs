/** Run through browser_cutover_draft.py in the private browser network. */
import assert from 'node:assert/strict'
import { access, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { chromium, expect as playwrightExpect } from '@playwright/test'
import { workerVersion } from './worker-version.mjs'

const { base, users, chat, evidence, signals, worker, earlyCandidate, rollback } = JSON.parse(
	await readFile('/dev/stdin', 'utf8'),
)
assert.equal(base, 'http://127.0.0.1:13456')
assert.ok(!process.env.DATABASE_URL && /^[a-f0-9-]{36}$/.test(chat))
assert.ok(['allow', 'block'].includes(worker))
assert.ok(['fresh', 'original'].includes(rollback))
const expect = playwrightExpect.configure({ timeout: 10_000 })
const runningWorker = worker === 'allow'
const address = base + '/ai?chat=' + chat
const conversation = '/api/v2/ai/conversations/' + chat
const firstDraft = '未发送 Alpha · first tab\nsecond line'
const secondDraft = '未发送 Bravo · other old tab'
const currentDraft = '未发送 Charlie · Svelte draft'
const rollbackDraft = '未发送 Delta · rollback test'
const legacy = (page) => page.locator('textarea[data-tour=ai-prompt]').first()
const current = (page) => page.locator('.ar-composer textarea').first()
const recovery = (page) => page.locator('[data-legacy-draft]')
const username = (page) => page.locator('input[autocomplete=username], #username').first()
const stamp = (page) => page.evaluate(() => performance.timeOrigin)
const browser = await chromium.launch({ executablePath: process.env.BROWSER_PATH })
const context = await browser.newContext({
	locale: 'en',
	viewport: { width: 1366, height: 900 },
	serviceWorkers: worker,
})
context.setDefaultTimeout(10_000)
const first = await context.newPage()
const retained = await context.newPage()
const other = await context.newPage()
const tabs = new Map([
	[first, 'first'],
	[retained, 'retained'],
	[other, 'other'],
])
const checks = []
const messages = []
const pageErrors = []
const workerTrace = []
const offOrigin = new Set()
let before, candidateDocument, otherDocument, release

context.on('weberror', (event) => pageErrors.push(event.error().name))
if (runningWorker) {
	await context.exposeBinding('cutoverWorkerEvent', ({ page }, event, state) => {
		if (['skipWaiting', 'controllerchange'].includes(event) && tabs.has(page))
			workerTrace.push({ tab: tabs.get(page), event, state })
	})
	await context.addInitScript(() => {
		const post = ServiceWorker.prototype.postMessage
		ServiceWorker.prototype.postMessage = function (...args) {
			if (args[0] === 'skipWaiting') void window.cutoverWorkerEvent('skipWaiting', this.state)
			return Reflect.apply(post, this, args)
		}
		navigator.serviceWorker.addEventListener('controllerchange', () => {
			void window.cutoverWorkerEvent('controllerchange', navigator.serviceWorker.controller?.state)
		})
	})
}
context.on('request', (request) => {
	const url = new URL(request.url())
	if (['http:', 'https:'].includes(url.protocol) && url.origin !== base) offOrigin.add(url.protocol)
	if (request.method() !== 'GET' && /\/api\/v[12]\/ai\/conversations(?:\/|$)/.test(url.pathname))
		messages.push(request.method())
})

async function phase(name, work) {
	const until = Date.now() + 50_000
	while (
		!(await access(join(signals, name + '.start')).then(
			() => true,
			() => false,
		))
	) {
		if (
			await access(join(signals, 'stop')).then(
				() => true,
				() => false,
			)
		)
			throw new Error('test stopped')
		assert.ok(Date.now() < until, 'did not enter ' + name)
		await sleep(40)
	}
	await work()
	await writeFile(join(signals, name + '.done'), '')
}
async function check(name, data = {}) {
	checks.push({ name, ...data })
	await writeFile(
		join(evidence, 'checks.json'),
		JSON.stringify({ worker, earlyCandidate, rollback, width: 1366, checks }, null, 2) + '\n',
	)
}
async function login(page, actor) {
	await expect(username(page)).toBeVisible()
	await username(page).fill(actor.username)
	await page.locator('input[type=password]').first().fill(actor.password)
	const response = page.waitForResponse(
		(response) =>
			new URL(response.url()).pathname === '/api/v2/login' && response.request().method() === 'POST',
	)
	await page.locator('.login-submit, button[type=submit]').filter({ visible: true }).first().click()
	assert.equal((await response).status(), 200)
	await expect(username(page)).toBeHidden()
}
async function open(page, input) {
	await page.goto(address, { waitUntil: 'domcontentloaded' })
	await expect(input(page)).toBeVisible()
	await expect(page).toHaveURL(address)
}
async function verifiedOwner(page, actor) {
	const uid = await page.evaluate(async () => {
		const token = localStorage.getItem('token')
		if (!token) return 0
		const reply = await fetch('/api/v2/user', {
			headers: { Authorization: 'Bearer ' + token },
			cache: 'no-store',
		})
		return reply.ok ? (await reply.json()).id : 0
	})
	assert.equal(uid, actor.uid)
}
async function maintenance(page, throughWorker) {
	const info = page.waitForResponse(
		(response) => new URL(response.url()).pathname === '/api/v2/info' && response.status() === 503,
	)
	const result = await page.evaluate(async () => {
		const response = await fetch('/api/v2/info', { cache: 'no-store' })
		const body = await response.json()
		return [
			response.status,
			response.headers.get('Cache-Control'),
			response.headers.get('Retry-After'),
			!!body.message,
		]
	})
	assert.deepEqual(result, [503, 'no-store', '10', true])
	assert.equal((await info).fromServiceWorker(), throughWorker)
}
async function workerAt(page, target, version) {
	await page.waitForFunction(async (target) => {
		const registration = await navigator.serviceWorker.getRegistration('/')
		return target === 'waiting'
			? registration?.waiting?.state === 'installed'
			: !!navigator.serviceWorker.controller
	}, target)
	let found
	await expect
		.poll(async () => {
			found = await page.evaluate(workerVersion, target).catch(() => undefined)
			return version instanceof RegExp ? version.test(found ?? '') : found === version
		})
		.toBe(true)
	return found
}
async function checkForWorker(page) {
	await page.bringToFront()
	assert.equal(
		await page.evaluate(async () => {
			const registration = await navigator.serviceWorker.getRegistration('/')
			if (!registration) return false
			await registration.update()
			return true
		}),
		true,
	)
}
async function workerSnapshot(page) {
	if (!runningWorker || !page.url().startsWith(base)) return
	return await Promise.all(
		['active', 'waiting', 'controller'].map(async (target) => [
			target,
			await page.evaluate(workerVersion, target).catch(() => null),
		]),
	).then(Object.fromEntries)
}
async function openCandidateControl() {
	await open(other, current)
	await verifiedOwner(other, users[0])
	await expect(current(other)).toHaveValue('')
	await expect(recovery(other)).toHaveCount(0)
	await current(other).fill(rollbackDraft)
	await expect(current(other)).toHaveAttribute('data-text-recovery', 'true')
	otherDocument = await stamp(other)
}
async function noPrivateCache(page) {
	const result = await page.evaluate(async () => {
		const paths = []
		for (const name of await caches.keys()) {
			const cache = await caches.open(name)
			for (const entry of await cache.keys()) paths.push(new URL(entry.url).pathname)
		}
		return {
			assets: paths.filter((path) => path.startsWith('/assets/')).length,
			privateEntries: paths.filter((path) => /^\/(?:api(?:\/|$)|ai(?:\/|$))/.test(path)).length,
		}
	})
	assert.equal(result.privateEntries, 0)
	return result
}
async function promptReload(page, accepted) {
	const prompting = page.waitForEvent('dialog', { timeout: 3500 })
	void prompting.catch(() => undefined)
	await page.evaluate(() => setTimeout(() => location.reload(), 0))
	const dialog = await prompting
	assert.equal(dialog.type(), 'beforeunload')
	await (accepted ? dialog.accept() : dialog.dismiss())
}

try {
	await phase('open-81', async () => {
		await first.goto(base + '/login', { waitUntil: 'domcontentloaded' })
		await login(first, users[0])
		await open(first, legacy)
		await open(retained, legacy)
		if (runningWorker) {
			release = await workerAt(first, 'controller', /^v?2\.7\.1-aster\.81$/)
			await workerAt(retained, 'controller', release)
		}
		await verifiedOwner(first, users[0])
		await legacy(first).fill(firstDraft)
		await legacy(retained).fill(secondDraft)
		before = [await stamp(first), await stamp(retained)]
		await check('two separately opened .81 tabs keep independent drafts', {
			legacyWorker: release,
			...(await noPrivateCache(first)),
		})
	})
	await phase('maintenance-1', async () => {
		await maintenance(first, runningWorker)
		await expect(legacy(first)).toHaveValue(firstDraft)
		await expect(legacy(retained)).toHaveValue(secondDraft)
		assert.deepEqual([await stamp(first), await stamp(retained)], before)
		await check('first real maintenance response preserves both drafts', { status: 503 })
	})
	await phase('move-3', async () => {
		let next
		if (runningWorker) {
			await checkForWorker(first)
			next = await workerAt(first, 'waiting', /^v?3\.0\.0(?:[-+].+)?$/)
			await workerAt(first, 'controller', release)
			await expect(legacy(first)).toHaveValue(firstDraft)
			await expect(legacy(retained)).toHaveValue(secondDraft)
			assert.deepEqual([await stamp(first), await stamp(retained)], before)
			await check('3.0 worker is waiting while the two .81 documents and drafts remain', {
				worker: await workerSnapshot(first),
			})
		}
		if (earlyCandidate) await openCandidateControl()
		if (runningWorker) {
			await first.bringToFront()
			await first.locator('.update-notification').getByRole('button').click()
			await workerAt(retained, 'controller', next)
		} else await first.reload({ waitUntil: 'domcontentloaded' })
		await expect(current(first)).toBeVisible()
		await expect(first).toHaveURL(address)
		await verifiedOwner(first, users[0])
		await expect(current(first)).toHaveValue('')
		await expect(recovery(first)).toBeVisible()
		assert.notEqual(await stamp(first), before[0])
		assert.equal(await stamp(retained), before[1])
		await expect(legacy(retained)).toHaveValue(secondDraft)
		if (!earlyCandidate) await openCandidateControl()
		await expect(current(other)).toHaveValue(rollbackDraft)
		if (runningWorker) {
			await workerAt(first, 'controller', next)
			await workerAt(other, 'controller', next)
		}
		const authorized = first.waitForResponse(
			(response) =>
				new URL(response.url()).pathname === conversation && response.request().method() === 'GET',
		)
		await recovery(first)
			.getByRole('button', { name: /Restore text|取回草稿/ })
			.click()
		const view = await authorized
		assert.equal(view.status(), 200)
		assert.match(view.headers()['cache-control'], /no-store/)
		await expect(current(first)).toHaveValue(firstDraft)
		await expect(recovery(first)).toHaveCount(0)
		await current(first).fill(currentDraft)
		candidateDocument = await stamp(first)
		await check('only the reloaded tab may explicitly recover the owner draft through a real read', {
			candidateWorker: next,
			authorization: view.status(),
			...(await noPrivateCache(first)),
		})
	})
	await phase('maintenance-2', async () => {
		await maintenance(first, false)
		await expect(current(first)).toHaveValue(currentDraft)
		await expect(legacy(retained)).toHaveValue(secondDraft)
		await expect(current(other)).toHaveValue(rollbackDraft)
		await check('second real maintenance response preserves all three open drafts', { status: 503 })
	})
	await phase('back-81', async () => {
		const original = rollback === 'original'
		const returning = original ? first : other
		const remaining = original ? other : first
		const newText = original ? currentDraft : rollbackDraft
		const oldText = original ? firstDraft : ''
		if (runningWorker) {
			await checkForWorker(returning)
			await workerAt(returning, 'waiting', release)
			await check('rollback worker is waiting while the current document and text stay usable', {
				worker: await workerSnapshot(returning),
			})
		}
		await expect(current(returning)).toHaveAttribute('data-text-recovery', 'true')
		await current(returning).click()
		const documentBeforeReload = await stamp(returning)
		await promptReload(returning, false)
		await expect(current(returning)).toHaveValue(newText)
		assert.equal(await stamp(returning), documentBeforeReload)
		await promptReload(returning, true)
		await expect(legacy(returning)).toBeVisible()
		await expect(legacy(returning)).toHaveValue(oldText)
		assert.notEqual(await stamp(returning), documentBeforeReload)
		await verifiedOwner(returning, users[0])
		await expect(current(remaining)).toHaveValue(original ? rollbackDraft : currentDraft)
		await expect(legacy(retained)).toHaveValue(secondDraft)
		assert.equal(await stamp(remaining), original ? otherDocument : candidateDocument)
		assert.equal(await stamp(retained), before[1])
		assert.equal(
			await returning.evaluate(
				(draft) => Object.values(sessionStorage).some((text) => text.includes(draft)),
				newText,
			),
			false,
		)
		await check(
			'rollback loads .81 in the reloaded tab while the two unchanged documents keep their own text',
			{
				worker: await workerSnapshot(returning),
				nativeReloadWarning: true,
				legacyShowsOriginalDraft: original,
				...(await noPrivateCache(returning)),
			},
		)

		await remaining.locator('.identity').click()
		await remaining.getByText(/^(Sign out|退出登录)$/).click()
		for (const page of [first, retained, other]) {
			await expect(username(page)).toBeVisible()
			await expect(legacy(page)).toHaveCount(0)
			await expect(current(page)).toHaveCount(0)
		}
		await login(returning, users[1])
		await verifiedOwner(returning, users[1])
		const denied = await returning.evaluate(async (path) => {
			const response = await fetch(path, {
				headers: { Authorization: 'Bearer ' + localStorage.getItem('token') },
				cache: 'no-store',
			})
			return response.status
		}, conversation)
		assert.ok([403, 404].includes(denied))
		await returning.goto(base + '/ai', { waitUntil: 'domcontentloaded' })
		await expect(legacy(returning)).toBeVisible()
		await expect(legacy(returning)).toHaveValue('')
		await expect(current(remaining)).toHaveCount(0)
		assert.deepEqual(messages, [])
		assert.deepEqual(pageErrors, [])
		assert.equal(offOrigin.size, 0)
		await check(
			'sign-out clears all open workspaces and another account cannot read the original conversation',
			{
				denied,
				messageWrites: messages.length,
				...(await noPrivateCache(returning)),
			},
		)
	})
} catch (error) {
	const snapshots = {}
	for (const [name, page] of Object.entries({ first, retained, other }))
		snapshots[name] = await workerSnapshot(page).catch(() => undefined)
	await check('failure diagnostics', {
		workers: snapshots,
		workerTrace,
		pageErrors,
		oldDocumentRetained: before ? (await stamp(first)) === before[0] : undefined,
	})
	for (const [page, name] of tabs)
		await page
			.screenshot({ path: join(evidence, name + '-failure.png'), timeout: 1000 })
			.catch(() => undefined)
	throw error
} finally {
	await writeFile(join(evidence, 'worker-events.json'), JSON.stringify(workerTrace, null, 2) + '\n')
	await browser.close()
}
