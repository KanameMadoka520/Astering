/** Repeat cold entry through a task link. Report only anonymous timings, never payloads. */
import assert from 'node:assert/strict'
import { browser, out, url, LAB_LOGIN, request } from './lab.mjs'
let failed = 0
const sessions = new Map()
const runs = Number(process.env.ENTRY_ROUNDS || 8)
async function open(route, who, width, n, issue = '') {
	const page = await browser.newPage({
		locale: 'zh-CN',
		serviceWorkers: issue ? 'block' : 'allow',
		hasTouch: width < 500,
		storageState: sessions.get(who),
		viewport: { width, height: width > 500 ? 900 : 740 },
	})
	const start = Date.now()
	const times = []
	const elapsed = () => Date.now() - start
	const step = (name, ...data) => times.push([elapsed(), name, ...data])
	let count = 0
	const blocked = issue.startsWith('catalog')
		? /\/api\/v2\/projects(?:\?|$)/
		: issue.startsWith('task')
			? /\/api\/v2\/tasks\/\d+(?:\?|$)/
			: /\/api\/v2\/projects\/\d+\/views\/\d+\/buckets\/tasks(?:\?|$)/
	const reset = issue.endsWith('reset')
	let attempts = 0
	const followUps = []
	let first = 0
	let documents = 0
	let writes = 0
	let release
	const held = new Promise((resolve) => (release = resolve))
	if (issue) {
		await page.route(blocked, async (intercept) => {
			// Pagination is part of a successful catalog read, not a retry.
			const part = Number(new URL(intercept.request().url()).searchParams.get('page') || 1)
			if (issue.startsWith('catalog') && part !== 1) {
				followUps.push(part)
				return intercept.continue()
			}
			attempts++
			if (attempts > 1) return intercept.continue()
			first = elapsed()
			if (reset) return intercept.abort('connectionreset')
			await held
			await intercept.abort('aborted').catch(() => {})
		})
	}
	const active = new Map()
	function key(req) {
		const path = new URL(req.url()).pathname
		if (path.startsWith('/api/')) return path.replace(/\d+/g, '_')
		if (req.resourceType() === 'script') return path.split('/').pop()?.split('-')[0]
		return req.resourceType()
	}
	page.on('pageerror', (e) => step('frontend', e.name))
	page.on('request', (req) => {
		if (req.resourceType() === 'script') count++
		if (req.resourceType() === 'document') documents++
		if (
			!['GET', 'HEAD'].includes(req.method()) &&
			/^\/api\/v2\/(tasks|projects)(\/|$)/.test(new URL(req.url()).pathname)
		)
			writes++
		if (req.resourceType() === 'fetch') step('begin', key(req))
		active.set(req, elapsed())
	})
	page.on('response', (r) => {
		const req = r.request()
		if (r.status() >= 400 || req.resourceType() === 'fetch') step('headers', key(req), r.status())
	})
	page.on('requestfinished', (req) => {
		if (req.resourceType() === 'fetch') step('received', key(req))
		active.delete(req)
	})
	page.on('requestfailed', (req) => {
		step('failed', key(req), req.failure()?.errorText?.slice(0, 55))
		active.delete(req)
	})
	try {
		await page.goto(url + route, { waitUntil: 'domcontentloaded' })
		if (!sessions.has(who)) {
			await page.locator('input[autocomplete=username]').fill(who)
			await page.locator('#password').fill(LAB_LOGIN)
			await page.locator('button[type=submit]').click()
		}
		if (issue) {
			const name = reset
				? '重试'
				: issue === 'catalog'
					? '重新获取项目'
					: issue === 'task'
						? '重新获取任务'
						: '重新加载看板'
			const action = page.locator('.stage').getByRole('button', { name, exact: true })
			await action.waitFor({ state: 'visible', timeout: 13000 })
			assert.equal(attempts, 1)
			assert.equal(await page.locator('.discussion').count(), 0)
			if (!reset) {
				assert(first && elapsed() - first > 4200)
				await page.screenshot({ path: out + '/entry-' + n + '-slow.png' })
			}
			await action.click()
		}
		await page.locator('.discussion').waitFor({ state: 'visible', timeout: 8500 })
		if (issue) {
			assert.equal(attempts, 2)
			assert.deepEqual(
				[...followUps].sort((a, b) => a - b),
				followUps.map((_, i) => i + 2),
			)
			assert.equal(documents, 1)
			assert.equal(writes, 0)
			assert.equal(new URL(page.url()).searchParams.get('task'), route.split('/').pop())
		}
		sessions.set(who, await page.context().storageState())
		const board = times.filter((a) => a[1] === 'received' && a[2].endsWith('/buckets/tasks'))
		console.log('OK', n, width, who, issue || 'direct', elapsed(), count, JSON.stringify(board))
	} catch (e) {
		failed++
		// The failed attempt may already have rotated the login cookie.
		sessions.delete(who)
		const pending = [...active].map(([req, ms]) => [key(req), elapsed() - ms])
		const status = await page.locator('.stage').count()
		console.log(
			'FAILED',
			n,
			width,
			who,
			elapsed(),
			e.name,
			e.stack?.match(/board-entry\.mjs:\d+:\d+/)?.[0],
			'online',
			await page.evaluate(() => navigator.onLine),
			'stage',
			status,
			'pending',
			pending,
			'steps',
			JSON.stringify(times),
		)
		await page.screenshot({ path: out + '/entry-' + n + '.png' })
	} finally {
		release()
		await page.close()
	}
}
try {
	const { token } = await request('/login', { username: 'mapper', password: LAB_LOGIN })
	const { items } = await request('/projects?per_page=50', null, token)
	const sea = items.find((p) => p.identifier === 'SEA').id
	const task = await request('/projects/' + sea + '/tasks', { title: '私有访问复测' }, token)
	for (let n = 0; n < runs; n++)
		await open('/tasks/' + task.id, ['editor', 'reader'][n % 2], [320, 390, 1366][n % 3], n)
	await open('/tasks/' + task.id, 'editor', 320, runs, 'stalled')
	await open('/tasks/' + task.id, 'reader', 1366, runs + 1, 'reset')
	await open('/tasks/' + task.id, 'editor', 390, runs + 2, 'task')
	await open('/tasks/' + task.id, 'reader', 320, runs + 3, 'catalog')
	await open('/tasks/' + task.id, 'reader', 1366, runs + 4, 'task-reset')
	await open('/tasks/' + task.id, 'editor', 390, runs + 5, 'catalog-reset')
	assert.equal(failed, 0)
} finally {
	await browser.close()
}
