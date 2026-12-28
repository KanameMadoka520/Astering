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
	let boards = 0
	let documents = 0
	let writes = 0
	let release
	const held = new Promise((resolve) => (release = resolve))
	if (issue) {
		await page.route(/\/api\/v2\/projects\/\d+\/views\/\d+\/buckets\/tasks(?:\?|$)/, async (intercept) => {
			boards++
			if (boards > 1) return intercept.continue()
			if (issue === 'reset') return intercept.abort('connectionreset')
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
			const action = page
				.locator('.stage')
				.getByRole('button', { name: issue === 'reset' ? '重试' : '重新加载看板', exact: true })
			await action.waitFor({ state: 'visible', timeout: 13000 })
			assert.equal(boards, 1)
			assert.equal(await page.locator('.discussion').count(), 0)
			if (issue === 'stalled') {
				const begin = times.find((x) => x[1] === 'begin' && x[2].endsWith('/buckets/tasks'))
				assert(begin && elapsed() - begin[0] > 4200)
				await page.screenshot({ path: out + '/entry-' + n + '-slow.png' })
			}
			await action.click()
		}
		await page.locator('.discussion').waitFor({ state: 'visible', timeout: 8500 })
		if (issue) {
			assert.equal(boards, 2)
			assert.equal(documents, 1)
			assert.equal(writes, 0)
			assert.equal(new URL(page.url()).searchParams.get('task'), route.split('/').pop())
		}
		sessions.set(who, await page.context().storageState())
		const board = times.filter((a) => a[1] === 'received' && a[2].endsWith('/buckets/tasks'))
		console.log('OK', n, width, who, issue || 'direct', elapsed(), count, JSON.stringify(board))
	} catch (e) {
		failed++
		const pending = [...active].map(([req, ms]) => [key(req), elapsed() - ms])
		const status = await page.locator('.stage').count()
		console.log(
			'FAILED',
			n,
			width,
			who,
			elapsed(),
			e.name,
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
	assert.equal(failed, 0)
} finally {
	await browser.close()
}
