import assert from 'node:assert/strict'
import { join } from 'node:path'
import { chromium, firefox, webkit, expect } from '@playwright/test'

const {
	LAB_ORIGIN: base, LAB_DATABASE: database, APP_EVIDENCE: folder,
	APP_VERSION: version, APP_DATE_TASK: task, SYNTHETIC_LAB_LOGIN: password, ENGINE: engine,
} = process.env
assert.match(base, /^http:\/\/127\.0\.0\.1:[1-9]\d+$/)
assert.match(database, /^rehearsal_[0-9a-f]{12}_b$/)
assert.match(task, /^[1-9]\d*$/)
assert(password && !process.env.DATABASE_URL)
const legacy = version === 'legacy'
const api = base + '/api/v2'
const endpoint = '/tasks/' + task
const browser = await { chromium, firefox, webkit }[engine].launch({ executablePath: process.env.BROWSER_PATH })
const outside = []

async function actor(width, username = 'reader', timezoneId = 'UTC', inherited) {
	const ctx = await browser.newContext({ viewport: { width, height: 900 }, timezoneId, hasTouch: width < 500, serviceWorkers: 'block', storageState: inherited?.state })
	await ctx.route('**/*', (route) => {
		if (new URL(route.request().url()).origin === base) return route.continue()
		outside.push('outbound browser request')
		return route.abort()
	})
	let token = inherited?.token
	if (!token) {
		const login = await ctx.request.post(api + '/login', { data: { username, password } })
		assert.equal(login.status(), 200)
		;({ token } = await login.json())
	}
	const send = async (path, method = 'GET', data, status = 200) => {
		const headers = { Authorization: 'Bearer ' + token }
		if (method === 'PATCH') headers['Content-Type'] = 'application/merge-patch+json'
		const response = await ctx.request.fetch(api + path, { method, data, headers })
		assert([status].flat().includes(response.status()), `${method} ${path}: ${response.status()}`)
		return response
	}
	const read = async (path) => (await send(path)).json()
	const { id } = await read('/user')
	const p = await ctx.newPage()
	await p.addInitScript(({ base, token, id }) => {
		localStorage.setItem('API_URL', base)
		if (token) localStorage.setItem('token', token)
		for (const language of ['auto', 'en', 'zh-CN']) localStorage.removeItem('astering.ui.person.' + id + '.lang.' + language)
	}, { base, token: legacy ? token : '', id })
	const settings = (date_display, time_format, language = 'en', timezone = 'UTC') => send('/user/settings/general', 'PATCH', {
		language, timezone, frontend_settings: { date_display, time_format },
	}, [200, 204, 304])
	return { ctx, p, send, read, settings, token }
}

const metadata = (p) => legacy ? p.locator('.task-view .created') : p.locator('[data-task-timestamps]')
const field = (p, key) => legacy ? metadata(p).locator('time').nth(['created', 'updated', 'completed'].indexOf(key)).locator('span').first() : metadata(p).locator('[data-task-time="' + key + '"]')

async function open(p, path, ready) {
	await p.goto(base + path)
	const repair = p.getByRole('button', { name: /Reload (this )?page|重新加载/ })
	await expect(ready.or(repair).first()).toBeVisible()
	if (await repair.isVisible()) {
		console.log(version, 'startup reported missing resources; clicked its reload control once')
		await repair.click()
	}
}

const formats = new Map([
	['relative', '5 days ago'], ['mm-dd-yyyy', '07-25-2022'], ['dd-mm-yyyy', '25-07-2022'],
	['yyyy-mm-dd', '2022-07-25'], ['mm/dd/yyyy', '07/25/2022'], ['dd/mm/yyyy', '25/07/2022'],
	['yyyy/mm/dd', '2022/07/25'], ['dayMonthYear', 'July 25, 2022'], ['weekdayDayMonthYear', 'Monday, July 25, 2022'],
])

async function displayFormats({ p, read, settings }) {
	const stored = await read(endpoint)
	assert.equal(Date.parse(stored.created), Date.parse('2022-07-25T12:00:00Z'))
	assert.equal(Date.parse(stored.updated), Date.parse('2022-07-26T13:15:00Z'))
	assert(stored.done)
	await p.clock.setFixedTime(new Date('2022-07-30T12:00:00Z'))
	for (const hour of ['12h', '24h']) {
		for (const [style, expected] of formats) {
			await settings(style, hour)
			const created = field(p, 'created')
			try {
				await open(p, endpoint, created)
				await expect(created).toContainText(expected, { timeout: 8500 })
			} catch (error) {
				await p.screenshot({ path: join(folder, 'task-timestamp-missing.png') })
				throw error
			}
			if (style !== 'relative') await expect(created).toContainText(hour === '12h' ? '12:00 PM' : '12:00')
			if (hour === '24h') await expect(created).not.toContainText(/AM|PM/)
		}
	}
	await expect(field(p, 'updated')).toContainText('13:15')
	await expect(field(p, 'completed')).toContainText('21:00')
	await p.screenshot({ path: join(folder, 'task-timestamp-1440.png') })
	await p.clock.setFixedTime(new Date())
	console.log(version, 'nine task date formats and both time modes, updated and completed values PASS')
}

async function dueHint({ p, send, read, settings }, language, hour) {
	await settings('yyyy-mm-dd', hour, language)
	const project = await (await send('/projects', 'POST', { title: 'Date hint project' }, 201)).json()
	const item = await (await send('/projects/' + project.id + '/tasks', 'POST', { title: 'Date hint task', due_date: '2026-10-01T17:30:00Z' }, 201)).json()
	const source = await read('/projects/' + project.id)
	const list = source.views.find((view) => view.view_kind === 'list')
	const due = legacy ? p.locator('.task .dueDate').first() : p.locator('time[datetime="' + item.due_date + '"]')
	await open(p, '/projects/' + project.id + '/' + list.id, due)
	const shown = hour === '24h' ? '17:30' : '5:30'
	if (legacy) {
		await due.hover()
		const tooltip = p.locator('.v-popper--theme-tooltip.v-popper__popper--shown')
		await expect(tooltip).toContainText(shown)
		if (hour === '24h') await expect(tooltip).not.toContainText(/AM|PM|下午/)
		else await expect(tooltip).toContainText(/PM|下午/)
	} else {
		await expect(due).toHaveAttribute('title', new RegExp(shown))
		if (hour === '24h') await expect(due).not.toHaveAttribute('title', /AM|PM|下午/)
		else await expect(due).toHaveAttribute('title', /PM|下午/)
	}
	console.log(version, language, hour, 'due date hint uses stored hour mode PASS')
}

async function mobile(inherited, stranger) {
	const owner = await actor(320, 'reader', legacy ? 'Asia/Shanghai' : 'America/New_York', inherited)
	const { ctx, p, settings } = owner
	await settings('yyyy/mm/dd', '24h', 'zh-CN', 'Asia/Shanghai')
	await open(p, endpoint, field(p, 'created'))
	await expect(field(p, 'created')).toContainText('2022/07/25 20:00')
	await expect(field(p, 'updated')).toContainText('2022/07/26 21:15')
	await expect(field(p, 'completed')).toContainText('2022/07/28 05:00')
	await expect.poll(() => p.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(321)
	await metadata(p).scrollIntoViewIfNeeded()
	await p.screenshot({ path: join(folder, 'task-timestamp-320.png') })
	await ctx.close()
	await stranger.send(endpoint, 'GET', undefined, [403, 404])
	if (!legacy) {
		await stranger.p.goto(base + endpoint)
		await expect(stranger.p.getByText('Task timestamps fixture', { exact: true })).toHaveCount(0)
		await expect(metadata(stranger.p)).toHaveCount(0)
	}
	await stranger.ctx.close()
	console.log(version, '320 Chinese timestamps across civil midnight and unrelated account denied PASS')
}

try {
	const owner = await actor(1440)
	const stranger = await actor(320, 'mapper')
	await displayFormats(owner)
	for (const language of ['en', 'de-DE', 'zh-CN']) {
		for (const hour of ['12h', '24h']) await dueHint(owner, language, hour)
	}
	const inherited = { state: await owner.ctx.storageState(), token: owner.token }
	await owner.ctx.close()
	await mobile(inherited, stranger)
	assert.deepEqual(outside, [])
} finally {
	await browser.close()
}
