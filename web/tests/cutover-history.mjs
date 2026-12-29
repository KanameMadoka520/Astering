import assert from 'node:assert/strict'
import { access, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { chromium, expect as playwrightExpect } from '@playwright/test'

const { base, evidence, signals, users, width } = JSON.parse(await readFile('/dev/stdin', 'utf8'))
assert.match(base, /^http:\/\/127\.0\.0\.1:\d+$/)
const expect = playwrightExpect.configure({ timeout: 10_000 })
const browser = await chromium.launch({ executablePath: process.env.BROWSER_PATH })
const mobile = width === 390
const context = await browser.newContext({
	baseURL: base,
	locale: 'en',
	viewport: { width, height: mobile ? 844 : 900 },
	isMobile: mobile,
	hasTouch: mobile,
	reducedMotion: 'reduce',
	serviceWorkers: 'block',
})
const observer = await browser.newContext({ baseURL: base, serviceWorkers: 'block' })
const page = await context.newPage()
page.setDefaultTimeout(10_000)
const phases = []
const reads = []
const problems = []
const api = '/api/v2'
const chat = (index) => '018cf7ac-cee6-798d-9888-' + String(index).padStart(12, '0')
const item = (index) => api + '/ai/conversations/' + chat(index)
const fullPath = item(1)
const windowPath = fullPath + '/history-window'
const viewport = page.getByRole('region', { name: 'Conversation transcript', exact: true })
const currentRoute = (index) => base + '/ai?chat=' + chat(index)
let timeOrigin

const button = (label) => page.getByRole('button', { name: label, exact: true })
const activate = (locator) => (mobile ? locator.tap() : locator.click())
const seen = (path, start) =>
	page.waitForResponse((response) => {
		const url = new URL(response.url())
		return (
			response.request().method() === 'GET' &&
			url.pathname === path &&
			url.searchParams.get('start') === start
		)
	})
async function show(round) {
	const row = viewport.locator('article[data-index="' + (round - 1) + '"]')
	await expect(row).toContainText('第 ' + round + ' 次近岸观测')
	await expect
		.poll(() =>
			row.evaluate((node) => {
				const box = node.getBoundingClientRect()
				const frame = node.closest('.ar-viewport').getBoundingClientRect()
				return box.bottom > frame.top && box.top < frame.bottom
			}),
		)
		.toBe(true)
}
async function jump(round) {
	await activate(button('Jump to turn'))
	await page.getByRole('spinbutton', { name: 'Turn number' }).fill(String(round))
	await activate(button('Go'))
}
async function select(index) {
	const directory = page.getByRole('complementary', { name: 'Conversations', exact: true })
	await expect(button('Conversation history')).toBeVisible()
	if (!(await directory.isVisible())) await activate(button('Conversation history'))
	await activate(directory.locator('a[title="Atlas ' + index + '"]'))
	await expect(page).toHaveURL(currentRoute(index))
}
async function read(path, headers) {
	return observer.request.get(path, { headers, maxRedirects: 0 })
}
async function authenticate(user) {
	const session = await observer.request.post(api + '/login', {
		data: { username: user.username, password: user.password },
		maxRedirects: 0,
	})
	assert.equal(session.status(), 200)
	return { Authorization: 'Bearer ' + (await session.json()).token }
}
async function phase(name, task) {
	await expect
		.poll(
			() =>
				access(join(signals, name + '.start')).then(
					() => true,
					() => false,
				),
			{
				timeout: 22_000,
			},
		)
		.toBe(true)
	const result = await task()
	phases.push({ name, ...result })
	await writeEvidence()
	await writeFile(join(signals, name + '.done'), '')
}
function writeEvidence() {
	return writeFile(
		join(evidence, 'checks.json'),
		JSON.stringify({ width, phases, reads, problems }, null, 2) + '\n',
	)
}

try {
	await context.route('**/*', (route) => {
		const url = new URL(route.request().url())
		if (url.origin === base || ['data:', 'blob:'].includes(url.protocol)) return route.fallback()
		problems.push('non-lab URL blocked')
		return route.abort()
	})
	page.on('pageerror', (error) => problems.push(error.name))
	page.on('response', (response) => {
		const url = new URL(response.url())
		const match = /^\/api\/v2\/ai\/conversations\/([^/]+)(\/history-window)?$/.exec(url.pathname)
		if (match && response.request().method() === 'GET')
			reads.push([match[1], match[2] ? 'window' : 'full', url.searchParams.get('start'), response.status()])
	})
	await page.addInitScript(
		(ids) => {
			for (const id of ids)
				for (const locale of ['auto', 'en', 'zh-CN'])
					localStorage.setItem('astering.ui.person.' + id + '.lang.' + locale, 'en')
		},
		users.map((user) => user.uid),
	)
	let outsider
	let owner
	await phase('window-rust', async () => {
		outsider = await authenticate(users[1])
		owner = await authenticate(users[0])
		assert.equal((await read(windowPath, outsider)).status(), 404)
		assert.equal((await read(fullPath, outsider)).status(), 404)
		await page.goto('/ai', { waitUntil: 'domcontentloaded' })
		await page.locator('input[autocomplete=username]').fill(users[0].username)
		await page.locator('#password').fill(users[0].password)
		await activate(page.locator('button[type=submit]'))
		const start = seen(windowPath, null)
		await select(1)
		const first = await start
		assert.equal(first.status(), 200)
		const data = await first.json()
		assert.equal(data.mode, 'window')
		assert.equal(data.total_turns, 1000)
		assert.equal(data.start, 984)
		assert.equal(data.conversation.turns.length, 16)
		await show(1000)
		const mid = seen(windowPath, '496')
		await jump(501)
		assert.equal((await mid).status(), 200)
		await show(501)
		assert.equal(reads.filter((entry) => entry[1] === 'full').length, 0)
		timeOrigin = await page.evaluate(() => performance.timeOrigin)
		return { first: 1000, middle: 501, outsider: 404 }
	})
	await phase('legacy-detail', async () => {
		assert.equal(await page.evaluate(() => performance.timeOrigin), timeOrigin)
		await show(501)
		const server = await read(api + '/info', outsider)
		assert.equal(server.status(), 200)
		assert.notEqual((await server.json()).conversation_history_window, true)
		assert.equal((await read(fullPath, outsider)).status(), 404)
		const missing = seen(windowPath, '144')
		const fallback = seen(fullPath, null)
		await jump(150)
		assert.equal((await missing).status(), 404)
		const response = await fallback
		assert.equal(response.status(), 200)
		await show(150)
		assert.equal(await page.evaluate(() => performance.timeOrigin), timeOrigin)
		const record = await read(fullPath, owner)
		assert.equal(record.status(), 200)
		const data = await record.json()
		assert.equal(data.id, chat(1))
		assert.equal(data.turns.length, 1000)
		assert.ok(!JSON.stringify(data).includes('window-private-context-do-not-project'))
		assert.match(response.headers()['cache-control'], /(?:^|,|\s)no-store(?:$|,|\s)/i)
		await activate(button('First turn'))
		await show(1)
		await activate(button('Latest turn'))
		await show(1000)
		assert.deepEqual(
			reads.filter((entry) => entry[0] === chat(1)),
			[
				[chat(1), 'window', null, 200],
				[chat(1), 'window', '496', 200],
				[chat(1), 'window', '144', 404],
				[chat(1), 'full', null, 200],
			],
		)
		await page.screenshot({ path: join(evidence, 'legacy-detail.png') })
		return { requested: 150, ends: [1, 1000], outsider: 404 }
	})
	await phase('returned-rust', async () => {
		assert.equal(await page.evaluate(() => performance.timeOrigin), timeOrigin)
		await show(1000)
		await jump(150)
		await show(150)
		assert.equal(reads.filter((entry) => entry[0] === chat(1) && entry[1] === 'full').length, 1)
		const next = seen(item(2) + '/history-window', null)
		await select(2)
		const response = await next
		assert.equal(response.status(), 200)
		assert.equal((await response.json()).mode, 'window')
		await show(1000)
		assert.equal((await read(item(2), outsider)).status(), 404)
		assert.deepEqual(problems, [])
		assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), true)
		await page.screenshot({ path: join(evidence, 'returned-rust.png') })
		return { sameDocument: true, originalRound: 150, nextUsesWindow: true, outsider: 404 }
	})
} catch (error) {
	await page.screenshot({ path: join(evidence, 'failure.png') }).catch(() => undefined)
	throw error
} finally {
	await writeEvidence()
	await observer.close()
	await context.close()
	await browser.close()
}
