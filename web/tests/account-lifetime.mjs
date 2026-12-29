import assert from 'node:assert/strict'
import { appendFile, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { chromium, expect as baseExpect } from '@playwright/test'
import { accountObjects } from './account-lifetime-objects.mjs'
import { inspectMappings } from './lifetime-mappings.mjs'
import { installCounters } from './arona-lifecycle-metrics.mjs'

const { home, evidence, password, switches, diagnostic, viewport, heapGroups } = JSON.parse(
	await readFile('/dev/stdin', 'utf8'),
)
assert.match(home, /^https:\/\/127\.0\.0\.1:\d+$/)
assert.match(evidence, /\/account-lifetime-[a-z0-9-]+$/)
assert.ok(password && !process.env.DATABASE_URL && [4, 12, 100].includes(switches))
const api = '/api/v2'
const expect = baseExpect.configure({ timeout: 15_000 })
const button = (root, name) => root.getByRole('button', { name, exact: true })
const usernames = ['mapper', 'visitor']
const projects = ['Beacon lifetime private survey', 'Estuary lifetime private survey']
const taskNames = ['Beacon lifetime private task', 'Estuary lifetime private task']
const limits = new Map([
	['credential', []],
	['catalogue', []],
])
const budgetWindow = 61_250
const statusCounts = new Map()
const advertisedLimits = new Set()
const failures = []
const samples = []

async function mark(phase, detail = '') {
	const line = [new Date().toISOString(), phase, detail].filter(Boolean).join(' ')
	console.log(line)
	await appendFile(join(evidence, 'browser-phases.log'), line + '\n')
}

function routeGroup(path, method) {
	if (path === api + '/login' && method === 'POST') return 'credential'
	if (path === api + '/user/account-sessions' && method === 'GET') return 'catalogue'
	if (path === api + '/user/account-sessions/remember' || path === api + '/user/account-sessions/switch')
		return 'credential'
}

function budget(now, count) {
	const entries = limits.get(count)
	while (entries.length && entries[0] <= now - budgetWindow) entries.shift()
	return entries
}

async function reserve(credentials, catalogues) {
	for (;;) {
		const now = performance.now()
		const waits = [
			['credential', credentials],
			['catalogue', catalogues],
		].map(([group, need]) => {
			const entries = budget(now, group)
			return entries.length + need > 10 ? entries[entries.length + need - 11] + budgetWindow - now : 0
		})
		const wait = Math.max(...waits)
		if (wait <= 0) return
		await delay(Math.ceil(wait) + 10)
	}
}

function proof(token) {
	assert.ok(typeof token === 'string' && token.split('.').length === 3, 'signed login response')
	const { id, sid } = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf8'))
	assert.ok(Number.isSafeInteger(id) && typeof sid === 'string' && sid.length > 0, 'identity response')
	return { id, sid }
}

function waitFor(page, path, method = 'POST') {
	const pending = page.waitForResponse(
		(response) => response.url() === home + api + path && response.request().method() === method,
		{ timeout: 15_000 },
	)
	void pending.catch(() => {})
	return pending
}

function credentials(page) {
	page.on('request', (request) => {
		const url = new URL(request.url())
		const group = url.origin === home && routeGroup(url.pathname, request.method())
		if (group) {
			const now = performance.now()
			const recent = budget(now, group)
			recent.push(now)
			if (recent.length > 10) failures.push('local budget exceeded ' + group)
		}
	})
	page.on('response', (response) => {
		const url = new URL(response.url())
		if (url.origin !== home || !url.pathname.startsWith(api + '/')) return
		const status = response.status()
		const path = url.pathname
		const group = routeGroup(path, response.request().method())
		const operation = group ? path.split('/').at(-1) : 'other'
		const limit = response.headers()['x-ratelimit-limit']
		if (group && limit) advertisedLimits.add(group + ':' + limit)
		const key = operation + ':' + status
		statusCounts.set(key, (statusCounts.get(key) ?? 0) + 1)
		if (status === 429) failures.push('HTTP 429 ' + operation)
	})
	page.on('pageerror', (error) => failures.push('pageerror ' + error.name))
}

async function signin(page, index) {
	await reserve(1, 0)
	await page.locator('input[autocomplete=username]').fill(usernames[index])
	await page.locator('#password').fill(password)
	const login = waitFor(page, '/login')
	await page.locator('button[type=submit]').click()
	const response = await login
	assert.equal(response.status(), 200, 'interactive login')
	const { token } = await response.json()
	await expect(page.locator('.identity')).toBeVisible()
	return token
}

async function seed(context, token, index) {
	async function create(path, data) {
		const result = await context.request.post(home + api + path, {
			data,
			headers: { Authorization: 'Bearer ' + token },
			maxRedirects: 0,
		})
		assert.ok(result.ok(), 'fixture creation HTTP ' + result.status())
		return result.json()
	}
	const project = await create('/projects', { title: projects[index] })
	const task = await create('/projects/' + project.id + '/tasks', {
		title: taskNames[index],
		description: '<p>Private account lifetime fixture.</p>',
	})
	return { project: project.id, task: task.id, proof: proof(token) }
}

async function remember(page) {
	await page.locator('.identity').click()
	const saved = waitFor(page, '/user/account-sessions/remember')
	await button(page, /^(Remember and switch|记住此账号并切换)$/).click()
	const response = await saved
	assert.ok(response.ok(), 'remember HTTP ' + response.status())
}

async function openBoard(page, fixtures, index) {
	await page.locator('a[href="/projects"]:visible').first().click()
	const entry = page.locator('a.record').filter({ hasText: projects[index] })
	await expect(entry).toHaveCount(1)
	await expect(page.getByText(projects[1 - index], { exact: true })).toHaveCount(0)
	await entry.click()
	const task = page.locator(`[data-open="${fixtures[index].task}"]`)
	await expect(task).toBeVisible()
	await expect(task).toContainText(taskNames[index])
	await expect(page.locator(`[data-open="${fixtures[1 - index].task}"]`)).toHaveCount(0)
}

async function waitForSocket(resources, previous) {
	await expect.poll(() => resources.totals.sockets).toBeGreaterThan(previous)
	await expect.poll(() => resources.active().sockets).toBe(1)
}

async function sample(page, context, resources, cycle, stage, index) {
	const snapshot = await resources.snapshot(cycle, 'settled')
	const row = {
		at: new Date().toISOString(),
		cycle,
		stage,
		account: index === 0 ? 'A' : 'B',
		heapBytes: snapshot.heapBytes,
		embedderHeapBytes: snapshot.embedderHeapBytes,
		backingStorageBytes: snapshot.backingStorageBytes,
		cdp: snapshot.cdp,
		timers: {
			timeouts: snapshot.app.timeouts,
			intervals: snapshot.app.intervals,
			frames: snapshot.app.frames,
		},
		renderedElements: await page.locator('*').count(),
		workers: snapshot.workers,
		pageWorkers: page.workers().length,
		serviceWorkers: context.serviceWorkers().length,
		openSockets: snapshot.network.active.sockets,
		realtimeConnections: snapshot.network.total.sockets,
		documentsLoaded: snapshot.network.total.documents,
		processes: snapshot.processes,
		rssKiB: snapshot.rssKiB,
		handles: snapshot.handles,
		processGroups: snapshot.processGroups,
		rendererMappings: inspectMemory ? await inspectMappings(inspectMemory) : undefined,
	}
	samples.push(row)
	await appendFile(join(evidence, 'samples.jsonl'), JSON.stringify(row) + '\n')
}

function median(values) {
	const ordered = [...values].sort((a, b) => a - b)
	const middle = Math.floor(ordered.length / 2)
	return ordered.length % 2 ? ordered[middle] : (ordered[middle - 1] + ordered[middle]) / 2
}

function trends() {
	const points = samples.filter((point) => point.stage === 'settled' && point.cycle >= 10)
	if (points.length < 6) return {}
	const metrics = {
		heapBytes: (point) => point.heapBytes,
		embedderHeapBytes: (point) => point.embedderHeapBytes,
		backingStorageBytes: (point) => point.backingStorageBytes,
		documents: (point) => point.cdp.documents,
		nodes: (point) => point.cdp.nodes,
		listeners: (point) => point.cdp.jsEventListeners,
		renderedElements: (point) => point.renderedElements,
		timers: (point) => point.timers.timeouts + point.timers.intervals,
		workers: (point) => point.workers,
		openSockets: (point) => point.openSockets,
		processes: (point) => point.processes,
		rssKiB: (point) => point.rssKiB,
		pssKiB: (point) => Object.values(point.processGroups).reduce((sum, group) => sum + group.pssKiB, 0),
		handles: (point) => point.handles,
	}
	return Object.fromEntries(
		Object.entries(metrics).map(([name, value]) => {
			const slopes = points.flatMap((first, index) =>
				points
					.slice(index + 1)
					.map((second) => (value(second) - value(first)) / (second.cycle - first.cycle)),
			)
			const early = median(points.slice(0, 3).map(value))
			const late = median(points.slice(-3).map(value))
			return [name, { early, late, difference: late - early, slopePerSwitch: median(slopes) }]
		}),
	)
}

const browser = await chromium.launch({ args: ['--ignore-certificate-errors'] })
const context = await browser.newContext({
	viewport,
	locale: 'en-US',
	timezoneId: 'UTC',
	ignoreHTTPSErrors: true,
})
const tab = await context.newPage()
tab.setDefaultTimeout(13_000)
const resources = await installCounters(
	tab,
	browser,
	context,
	home,
	'/api/v2/ai/conversations',
	false,
	false,
	true,
)
const inspectObjects =
	(diagnostic || heapGroups) && accountObjects(await context.newCDPSession(tab), heapGroups)
const inspectMemory = diagnostic && (await browser.newBrowserCDPSession())
const objectChecks = []
credentials(tab)
let cycle = 0

async function observeObjects(stage, expectedPrevious) {
	const { counts, groups } = await inspectObjects()
	if (heapGroups) {
		const browser = await tab.evaluate(() => ({
			history: history.length,
			resources: performance.getEntriesByType('resource').length,
			marks: performance.getEntriesByType('mark').length,
			measures: performance.getEntriesByType('measure').length,
		}))
		await appendFile(join(evidence, 'heap-groups.jsonl'), JSON.stringify({ stage, groups, browser }) + '\n')
	}
	await appendFile(
		join(evidence, 'objects.jsonl'),
		JSON.stringify({ at: new Date().toISOString(), stage, ...counts }) + '\n',
	)
	for (const [kind, { total, previousSurvivors }] of Object.entries(counts)) {
		if (total !== 1 || previousSurvivors !== expectedPrevious)
			objectChecks.push({ stage, kind, total, previousSurvivors })
	}
}

async function routeControl(fixtures, documentLoads) {
	await observeObjects('setup', 0)
	await mark('route-control-start')
	const previousSockets = resources.totals.sockets
	for (let visits = 1; visits <= 12; visits++) {
		await tab.getByRole('link', { name: 'Astering', exact: true }).click()
		await expect(tab.getByRole('heading', { name: /^(Workspace|工作台)$/ })).toBeVisible()
		await openBoard(tab, fixtures, 1)
		assert.ok(await tab.evaluate(() => window.accountLifetimeDocument), 'control keeps the same document')
		assert.equal(resources.totals.documents, documentLoads)
		assert.equal(resources.totals.sockets, previousSockets, 'control keeps its authenticated connection')
		if (visits % 4 === 0) {
			await delay(2200)
			await sample(tab, context, resources, visits, 'route-control', 1)
		}
	}
	await mark('route-control-end')
	await observeObjects('route-control-end', 1)
}

try {
	await mark('setup-start')
	await tab.goto(home + '/login')
	const fixtures = [await seed(context, await signin(tab, 0), 0)]
	await reserve(1, 1)
	await remember(tab)
	await expect(tab.locator('.remember')).toHaveCount(1)
	fixtures.push(await seed(context, await signin(tab, 1), 1))
	// Setup writes happened outside the page's already loaded project index.
	await tab.reload()
	await expect(tab.locator('.identity')).toBeVisible()
	await openBoard(tab, fixtures, 1)
	await waitForSocket(resources, 0)
	await tab.evaluate(() => {
		window.accountLifetimeDocument = true
	})
	const documentLoads = resources.totals.documents
	await delay(2200)
	await sample(tab, context, resources, 0, 'setup', 1)
	await tab.screenshot({ path: join(evidence, 'start-account-B.png') })
	if (diagnostic) await routeControl(fixtures, documentLoads)
	await mark('switches-start')
	for (cycle = 1; cycle <= switches; cycle++) {
		const index = cycle % 2 === 1 ? 0 : 1
		await reserve(2, 1)
		const started = performance.now()
		const previousSockets = resources.totals.sockets
		await remember(tab)
		const remembered = tab.locator('.remember')
		await expect(remembered).toHaveCount(2)
		for (const marker of [projects[1 - index], taskNames[1 - index]])
			await expect(tab.getByText(marker, { exact: true })).toHaveCount(0)
		await tab.evaluate(
			(old) => {
				const inspect = () => {
					if (old.some((marker) => document.body.textContent.includes(marker)))
						window.accountLifetimeForeign = true
				}
				window.accountLifetimeForeign = false
				window.accountLifetimeWatch = new MutationObserver(inspect)
				window.accountLifetimeWatch.observe(document.body, {
					childList: true,
					subtree: true,
					characterData: true,
				})
				inspect()
			},
			[projects[1 - index], taskNames[1 - index]],
		)
		const selected = waitFor(tab, '/user/account-sessions/switch')
		await remembered.filter({ hasText: usernames[index] }).getByRole('button').first().click()
		const response = await selected
		assert.equal(response.status(), 200, 'switch HTTP')
		const activated = proof((await response.json()).token)
		assert.equal(activated.id, fixtures[index].proof.id, 'selected account')
		assert.ok(activated.sid === fixtures[index].proof.sid, 'retains the saved session')
		await expect(tab.locator('.identity')).toBeVisible()
		await openBoard(tab, fixtures, index)
		await waitForSocket(resources, previousSockets)
		const state = await tab.evaluate(() => {
			window.accountLifetimeWatch.disconnect()
			delete window.accountLifetimeWatch
			return {
				sameDocument: window.accountLifetimeDocument,
				foreign: window.accountLifetimeForeign,
			}
		})
		assert.deepEqual(state, { sameDocument: true, foreign: false })
		assert.equal(resources.totals.documents, documentLoads, 'no document reload')
		assert.deepEqual(failures, [])
		await appendFile(
			join(evidence, 'switches.jsonl'),
			JSON.stringify({
				at: new Date().toISOString(),
				cycle,
				account: index === 0 ? 'A' : 'B',
				userScopeVerified: true,
				oldMarkersAppeared: false,
				sameDocument: true,
				openSockets: resources.active().sockets,
				interactiveMs: Math.round(performance.now() - started),
			}) + '\n',
		)
		if (cycle === 1) await tab.screenshot({ path: join(evidence, 'first-account-A.png') })
		if (cycle === 4 || cycle % 10 === 0 || (diagnostic && cycle === switches)) {
			await delay(2200)
			await sample(tab, context, resources, cycle, 'settled', index)
			if (diagnostic || (heapGroups && [10, 40, 70, 100].includes(cycle)))
				await observeObjects('switches-' + cycle, 0)
			await mark('switches-progress', String(cycle))
		}
	}
	await mark('switches-end', String(switches))
	await tab.screenshot({ path: join(evidence, 'end-account-B.png') })
	await mark('final-idle-start')
	await delay(switches === 100 || diagnostic ? 30_000 : 3000)
	await expect.poll(() => resources.active().sockets).toBe(1)
	await sample(tab, context, resources, switches, 'final-idle', 1)
	await mark('final-idle-end')
	if (heapGroups) await observeObjects('final-idle', 1)
	if (diagnostic) {
		await observeObjects('final-idle', 1)
		await mark('pressure-start')
		await resources.pressure()
		await delay(30_000)
		await expect.poll(() => resources.active().sockets).toBe(1)
		assert.ok(await tab.evaluate(() => window.accountLifetimeDocument), 'pressure keeps the same document')
		await sample(tab, context, resources, switches, 'pressure', 1)
		await observeObjects('pressure-end', 1)
		await mark('pressure-end')
	}
	assert.deepEqual(failures, [])
	assert.equal(statusCounts.get('switch:200'), switches)
	await writeFile(
		join(evidence, 'summary.json'),
		JSON.stringify(
			{
				switches,
				status: Object.fromEntries(statusCounts),
				rows: samples.length,
				advertisedLimits: [...advertisedLimits].sort(),
				trends: trends(),
				objectChecks,
			},
			null,
			2,
		) + '\n',
	)
	assert.deepEqual(objectChecks, [], 'app session and query clients remain scoped to the current identity')
} catch (error) {
	await mark('failed-switch', String(cycle))
	await tab.screenshot({ path: join(evidence, 'failure.png') }).catch(() => {})
	console.error(
		String(error.stack ?? error)
			.replaceAll(password, '[lab password]')
			.replace(/\beyJ[\w-]+\.[\w-]+\.[\w-]+\b/g, '[lab access token]'),
	)
	process.exitCode = 1
} finally {
	await browser.close()
}
