import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { chromium, expect as baseExpect } from '@playwright/test'

const {
	LAB_ORIGIN: base,
	LAB_DATABASE: database,
	APP_EVIDENCE: folder,
	APP_VERSION: version,
	SETTINGS_RECEIPT_SUITE: suite,
	OBSERVE_BASELINE: probe,
	SYNTHETIC_LAB_LOGIN: password,
} = process.env
assert.match(base, /^http:\/\/127\.0\.0\.1:[1-9]\d+$/)
assert.match(database, /^rehearsal_[0-9a-f]{12}_b$/)
assert.ok(password && !process.env.DATABASE_URL)
const legacy = version === 'legacy'
const gatewayStatus = suite.endsWith('-gateway') ? 503 : 408
const expect = baseExpect.configure({ timeout: 12_000 })
const browser = await chromium.launch()
const api = base + '/api/v2'
const button = (root, name) => root.getByRole('button', { name, exact: true })
const field = (page, name) => page.getByLabel(name, { exact: true })
let current

async function actor(width, username = 'reader') {
	const mobile = width === 320
	const context = await browser.newContext({
		viewport: { width, height: 900 },
		hasTouch: mobile,
		isMobile: mobile,
		locale: 'en-US',
		reducedMotion: 'reduce',
		serviceWorkers: 'block',
	})
	await context.route('**/*', (route) =>
		new URL(route.request().url()).origin === base ? route.continue() : route.abort(),
	)
	const login = await context.request.post(api + '/login', { data: { username, password } })
	assert.equal(login.status(), 200)
	const { token } = await login.json()
	const request = async (path) => {
		const response = await context.request.get(api + path, { headers: { Authorization: 'Bearer ' + token } })
		assert.equal(response.status(), 200)
		return response.json()
	}
	await context.addInitScript(
		({ base, token }) => {
			if (!token) return
			localStorage.setItem('API_URL', base)
			localStorage.setItem('token', token)
		},
		{ base, token: legacy ? token : '' },
	)
	const page = await context.newPage()
	page.setDefaultTimeout(13_000)
	const errors = []
	page.on('pageerror', (error) => errors.push(error.name))
	const open = async (path, target) => {
		current = page
		await page.goto(base + path)
		const reload = button(page, 'Reload page')
		await expect(target.or(reload).first()).toBeVisible()
		if (await reload.isVisible()) {
			console.log(version, 'initial read needed one page reload')
			await reload.click()
		}
		await expect(target).toBeVisible()
	}
	const click = (node) => (mobile && !legacy ? node.tap() : node.click())
	const shot = (name, mask = []) => page.screenshot({ path: join(folder, name + '-' + width + '.png'), mask })
	return { context, page, request, open, click, errors, shot }
}

async function mutate(actor, path, method, control) {
	await expect(control).toBeEnabled()
	const [response] = await Promise.all([
		actor.page.waitForResponse(
			(response) =>
				response.request().method() === method && new URL(response.url()).pathname === '/api/v2' + path,
			{ timeout: 18_000 },
		),
		actor.click(control),
	])
	return response
}

async function loseFirstReceipt(actor, endpoint, method) {
	const upstream = []
	const forwarded = []
	await actor.page.route('**/api/v2' + endpoint, async (route) => {
		if (route.request().method() !== method) return route.fallback()
		forwarded.push(method)
		if (forwarded.length !== 1) return route.continue()
		const response = await route.fetch({ maxRetries: 0 })
		upstream.push(response.status())
		assert.ok(response.ok())
		return route.fulfill({
			status: gatewayStatus,
			contentType: 'text/html',
			body: '<p>Receipt expired at the gateway</p>',
		})
	})
	return { upstream, forwarded }
}

async function blockOneRead(page, path) {
	const block = (route) =>
		route.request().method() === 'GET'
			? route.fulfill({ status: 503, body: 'Temporary read failure' })
			: route.fallback()
	const pattern = '**/api/v2' + path
	await page.route(pattern, block)
	return () => page.unroute(pattern, block)
}

async function general() {
	const owner = await actor(320)
	const other = await actor(1440)
	const path = '/user/settings/general'
	const form = (person) => ({
		name: field(person.page, legacy ? 'My Name' : 'Display name'),
		week: person.page.getByRole('combobox', { name: 'Week starts on' }),
		save: button(person.page, 'Save'),
		read: button(person.page, 'Reload settings'),
	})
	const one = form(owner)
	const two = form(other)
	const { forwarded, upstream } = await loseFirstReceipt(owner, path, 'PATCH')
	await owner.open(path, one.name)
	await one.name.fill('Synthetic harbor clerk')
	assert.equal((await mutate(owner, path, 'PATCH', one.save)).status(), gatewayStatus)
	assert.equal((await owner.request('/user')).settings.name, 'Synthetic harbor clerk')
	await other.open(path, two.name)
	await two.name.fill('Synthetic survey clerk')
	await two.week.selectOption('4')
	assert.ok((await mutate(other, path, 'PATCH', two.save)).ok())
	assert.equal((await owner.request('/user')).settings.name, 'Synthetic survey clerk')
	if (probe === '1') {
		assert.ok(!(await one.read.isVisible()), 'baseline already has recheck')
		assert.ok((await mutate(owner, path, 'PATCH', one.save)).ok())
		assert.equal((await owner.request('/user')).settings.name, 'Synthetic harbor clerk')
		assert.equal(forwarded.length, 2)
		console.log(
			version,
			'BASELINE a repeated PATCH overwrote the other session after a lost successful receipt',
		)
		return
	}
	if (legacy) {
		await expect(one.save).toBeEnabled()
		await owner.page.reload()
	} else {
		await expect(one.read).toBeVisible()
		await expect(one.name).toBeDisabled()
		await owner.shot('general-unconfirmed')
		const unblock = await blockOneRead(owner.page, '/user')
		await owner.click(one.read)
		await expect(owner.page.getByText('Could not read the current settings. Try again.')).toBeVisible()
		assert.equal(forwarded.length, 1)
		await unblock()
		await owner.click(one.read)
	}
	await expect(one.name).toHaveValue('Synthetic survey clerk')
	await expect(one.week).toHaveValue('4')
	assert.equal(forwarded.length, 1)
	assert.equal(upstream.length, 1)
	assert.equal((await owner.request('/user')).settings.name, 'Synthetic survey clerk')
	assert.equal((await owner.request('/user')).settings.week_start, 4)
	await owner.shot('general-confirmed')
	assert.deepEqual([...owner.errors, ...other.errors], [])
	console.log(
		version,
		'actual PATCH, HTML ' +
			gatewayStatus +
			' after commit, newer name and week start, read only and one original PATCH',
	)
}

async function bark() {
	const owner = await actor(320)
	const other = await actor(1440)
	const path = '/user/settings/push'
	const endpoint = '/user/push/bark'
	const form = (person) => ({
		server: field(person.page, legacy ? 'Bark server URL' : 'Server URL'),
		key: field(person.page, 'Device key'),
		save: button(person.page, legacy ? 'Save push settings' : 'Save settings'),
		test: button(person.page, legacy ? 'Send test push' : 'Send test'),
		read: button(person.page, 'Reload'),
	})
	const one = form(owner)
	const two = form(other)
	const secrets = [randomUUID(), randomUUID()]
	const addresses = ['https://127.0.0.1:1', 'https://127.0.0.1:2']
	const status = async (person) => {
		const data = await person.request(endpoint)
		assert.ok(!secrets.some((value) => JSON.stringify(data).includes(value)), 'response disclosed input')
		assert.equal(data.deliveries.length, 0)
		return data.settings
	}
	let tests = 0
	for (const person of [owner, other]) {
		await person.page.route('**/api/v2' + endpoint + '/test', (route) => {
			tests++
			return route.abort()
		})
	}
	const { forwarded, upstream } = await loseFirstReceipt(owner, endpoint, 'POST')
	await owner.open(path, one.server)
	await one.server.fill(addresses[0])
	await one.key.fill(secrets[0])
	assert.equal((await mutate(owner, endpoint, 'POST', one.save)).status(), gatewayStatus)
	const stored = await status(owner)
	assert.equal(stored.server_url, addresses[0])
	assert.equal(stored.has_key, true)
	if (probe === '1') {
		await expect(one.save).toBeEnabled()
		assert.ok(!(await one.read.isVisible()), 'baseline already has explicit read')
		console.log(
			version,
			'BASELINE successful save with lost receipt leaves a second click and no explicit recheck',
		)
		return
	}
	if (legacy) await owner.page.reload()
	else {
		await expect(one.read).toBeVisible()
		await expect(one.save).toBeDisabled()
		await expect(one.test).toBeDisabled()
		await expect.poll(async () => (await one.key.inputValue()).length).toBe(0)
		await owner.shot('bark-unconfirmed', [one.key])
		const unblock = await blockOneRead(owner.page, endpoint)
		await owner.click(one.read)
		await expect(owner.page.getByText('Could not read the push settings. Try again.')).toBeVisible()
		assert.equal(forwarded.length, 1)
		await unblock()
		await owner.click(one.read)
	}
	await expect(one.server).toHaveValue(addresses[0])
	await expect.poll(async () => (await one.key.inputValue()).length).toBe(0)
	assert.equal(forwarded.length, 1, 'read must not save')
	assert.equal(upstream.length, 1)

	// A stale draft loses the real revision comparison against the other device.
	await owner.page.route('**/api/v2' + endpoint, (route) =>
		route.request().method() === 'GET' ? route.abort() : route.fallback(),
	)
	await one.server.fill('https://127.0.0.1:3')
	// The draft remains in the current document. Do not refresh it while blocked.
	await other.open(path, two.server)
	await two.server.fill(addresses[1])
	await two.key.fill(secrets[1])
	assert.ok((await mutate(other, endpoint, 'POST', two.save)).ok())
	assert.equal((await status(other)).server_url, addresses[1])
	const response = await mutate(owner, endpoint, 'POST', one.save)
	assert.equal(response.status(), 409)
	assert.equal((await status(owner)).server_url, addresses[1])
	await owner.page.unroute('**/api/v2' + endpoint)
	if (legacy) await owner.page.reload()
	else {
		await expect(one.read).toBeVisible()
		await expect(one.test).toBeDisabled()
		owner.page.once('dialog', (event) => event.accept())
		await owner.click(one.read)
	}
	await expect(one.server).toHaveValue(addresses[1])
	await expect.poll(async () => (await one.key.inputValue()).length).toBe(0)
	assert.equal(tests, 0)
	assert.deepEqual([...owner.errors, ...other.errors], [])
	await owner.shot('bark-latest-confirmed', [one.key])
	console.log(
		version,
		'real save then HTML ' +
			gatewayStatus +
			', another session updates, stale revision 409, read only and zero sends',
	)
}

try {
	if (suite.startsWith('general')) await general()
	else await bark()
} catch (error) {
	console.error(version, 'FAIL', error.name, error.message.replace(/https?:\/\/[^\s'"]+/g, '[address]'))
	await current
		?.screenshot({
			path: join(folder, 'failure.png'),
			mask: [current.locator('input[type="password"]')],
			timeout: 2000,
		})
		.catch(() => undefined)
	process.exitCode = 1
} finally {
	await browser.close()
}
