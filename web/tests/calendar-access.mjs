import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { chromium, firefox, webkit, expect as baseExpect } from '@playwright/test'

const { origin: home, output: evidence, password } = JSON.parse(readFileSync(0, 'utf8'))
assert.match(home, /^http:\/\/127\.0\.0\.1:\d+$/)
assert.ok(!process.env.DATABASE_URL)
const engine = process.env.ENGINE
const width = engine === 'webkit' ? 320 : 390
const expect = baseExpect.configure({ timeout: 8500 })
const browser = await { chromium, firefox, webkit }[engine].launch({
	executablePath: process.env.BROWSER_PATH,
})
const context = await browser.newContext({
	locale: 'en-US',
	timezoneId: 'Europe/Paris',
	hasTouch: true,
	isMobile: engine !== 'firefox',
	reducedMotion: 'reduce',
	viewport: { width, height: 790 },
	serviceWorkers: 'block',
})
const visitor = await browser.newContext({
	locale: 'en-US',
	timezoneId: 'America/New_York',
	viewport: { width, height: 790 },
	serviceWorkers: 'block',
})
const facts = { engine, width, checks: [], errors: [], outside: [], reads: [], ws: [] }
for (const ctx of [context, visitor])
	await ctx.route('**/*', (route) => {
		const addr = new URL(route.request().url())
		if (addr.origin === home || ['blob:', 'data:'].includes(addr.protocol)) return route.continue()
		facts.outside.push(addr.hostname)
		return route.abort()
	})
const page = await context.newPage()
const publicPage = await visitor.newPage()
for (const tab of [page, publicPage]) tab.on('pageerror', (err) => facts.errors.push(err.name))
page.on('websocket', (socket) => {
	facts.ws.push(new URL(socket.url()).pathname)
	socket.on('socketerror', (error) => facts.ws.push(error))
	socket.on('framereceived', ({ payload }) => {
		try {
			const frame = JSON.parse(payload)
			if (frame.action === 'auth.success' || frame.event === 'project.access.changed')
				facts.ws.push(frame.event ?? frame.action)
		} catch {}
	})
})
page.on('response', (res) => {
	const url = new URL(res.url())
	if (url.pathname === '/api/v2/tasks/calendar')
		facts.reads.push({ status: res.status(), zone: url.searchParams.get('timezone') })
})
const button = (root, name) => root.getByRole('button', { name, exact: true })
const active = (tab) =>
	tab.evaluate(() => {
		const node = document.activeElement
		return {
			tag: node?.tagName,
			label:
				node?.getAttribute('aria-label') ||
				(node === document.body ? '' : node?.textContent?.trim().slice(0, 100)),
		}
	})
const probe = async (label, check, info = async () => {}) => {
	const pass = await check().then(
		() => true,
		() => false,
	)
	const extra = await info()
	facts.checks.push({ label, pass, extra })
	console.log(JSON.stringify({ label, pass, extra }))
	return pass
}
const shot = (tab, name) => tab.screenshot({ path: join(evidence, name + '.png'), animations: 'disabled' })
const step = (phase) => {
	facts.phase = phase
	console.log(phase)
}
async function login(username, request = context.request) {
	const post = (path, data) => request.post(home + '/api/v2' + path, { data, maxRedirects: 0 })
	assert.equal(
		(
			await post('/register', { username, password, language: 'en', email: username + '@example.test' })
		).status(),
		201,
	)
	const auth = await post('/login', { username, password })
	assert.equal(auth.status(), 200)
	const { token } = await auth.json()
	return async (path, method, data, codes = [200]) => {
		const res = await request.fetch(home + '/api/v2' + path, {
			method,
			data,
			headers: {
				authorization: 'Bearer ' + token,
				...(method === 'PATCH' ? { 'content-type': 'application/merge-patch+json' } : {}),
			},
			maxRedirects: 0,
		})
		assert.ok(codes.includes(res.status()), `${method} ${path} → ${res.status()}`)
		return res.ok() && res.status() !== 204 ? res.json() : undefined
	}
}
const when = (start, deltaMinutes) => new Date(start + deltaMinutes * 60_000).toISOString()
const calendarDate = '2026-11-03'
const internalMinute = 'Synthetic midnight minute test'
const publicAlias = 'Synthetic visitor booking test'
const slug = 'calendar-access-test'
const draftText = 'Unsent synthetic Arona draft test'

try {
	step('Create independent synthetic owner, observer and read-only project membership')
	const ownerContext = await browser.newContext()
	const owner = await login('calendar-owner-test', ownerContext.request)
	const readerName = 'calendar-reader-test'
	const reader = await login(readerName)
	await reader(
		'/user/settings/general',
		'PATCH',
		{ timezone: 'Asia/Shanghai', week_start: 1, language: 'en', frontend_settings: { time_format: '24h' } },
		[200, 204],
	)
	const { id } = await owner('/projects', 'POST', { title: 'Synthetic shared calendar test' }, [201])
	const userPath = `/projects/${id}/users`
	await owner(userPath, 'POST', { username: readerName, permission: 0 }, [201])
	assert.equal((await reader(`/projects/${id}`, 'GET')).max_permission, 0)
	const start = Date.parse(calendarDate + 'T00:00:00+08:00')
	const tasks = [
		{ title: internalMinute, start_date: when(start, 3), end_date: when(start, 4) },
		...Array.from({ length: 8 }, (_, i) => ({
			title: `Synthetic overlapping booking ${i + 1}`,
			start_date: when(start, -20 + i),
			end_date: when(start, 30 + i),
		})),
	]
	await owner(`/projects/${id}/tasks/bulk`, 'POST', { tasks }, [201])
	const hour = 3600000,
		day = 24 * hour
	const tomorrow = Math.floor((Date.now() + 8 * hour) / day) * day - 8 * hour + day
	const pubTask = await owner(
		`/projects/${id}/tasks`,
		'POST',
		{
			title: 'Synthetic original appointment',
			start_date: when(tomorrow, 600),
			end_date: when(tomorrow, 660),
		},
		[201],
	)
	const draft = {
		slug,
		title: 'Public calendar test',
		days: 8,
		start_hour: 9,
		end_hour: 18,
		weekdays: [0, 1, 2, 3, 4, 5, 6],
		format: 'html',
		content: '',
		custom_layout: false,
		projects: [{ id, alias: 'Shared schedule', mode: 'busy' }],
		tasks: [{ id: pubTask.id, alias: publicAlias, hidden: false }],
	}
	await reader('/showcase/publish', 'POST', draft)

	step('Verify public date and Shanghai clock independently of the visitor and author time zones')
	await publicPage.clock.install()
	const publicJson = (res) => new URL(res.url()).pathname === '/api/v2/public/' + slug
	const publicLoad = publicPage.waitForResponse(publicJson)
	await publicPage.goto(home + '/p/' + slug)
	assert.equal((await publicLoad).status(), 200)
	const tile = publicPage.locator(`button[data-day="${tomorrow}"]`)
	await tile.press('Enter')
	await expect(tile).toBeFocused()
	const publicEvent = publicPage.locator('li').filter({ hasText: publicAlias })
	await expect(publicEvent).toContainText('10:00')
	await reader('/user/settings/general', 'PATCH', { timezone: 'America/Los_Angeles' }, [200, 204])
	const publicRefresh = publicPage.waitForResponse(publicJson)
	await publicPage.clock.fastForward(61_000)
	assert.equal((await publicRefresh).status(), 200)
	await expect(publicEvent).toContainText('10:00')
	await expect(tile).toBeFocused()
	await expect(tile).toHaveAttribute('aria-pressed', 'true')
	await reader('/user/settings/general', 'PATCH', { timezone: 'Asia/Shanghai' }, [200, 204])

	step('Open the mobile week, leave an unsent Arona draft, then open the date group')
	await page.bringToFront()
	const params = new URLSearchParams({
		view: 'week',
		date: calendarDate,
		at: '00:05',
		zoom: '100',
		lunar: '0',
		project: String(id),
	})
	await page.goto(home + '/calendar?' + params)
	const route = page.url()
	const group = button(page.locator(`[data-timeline-date="${calendarDate}"]`), 'View overlapping events · 9')
	await expect(group).toBeVisible()
	const root = await page.evaluateHandle(() => document.documentElement)
	const dock = page.getByRole('dialog', { name: 'Arona panel', exact: true })
	await button(page, 'Open Arona panel').click()
	const textarea = dock.locator('.ar-composer textarea')
	await expect(textarea).toBeVisible()
	await textarea.fill(draftText)
	await button(dock, 'Minimize').click()
	await group.press('Enter')
	const modal = page
		.locator('dialog[open]')
		.filter({ has: page.locator(`[data-agenda-date="${calendarDate}"]`) })
	const minute = modal.getByRole('button', { name: internalMinute })
	await expect(minute).toContainText('00:03–00:04')
	await minute.focus()
	await expect(minute).toBeFocused()
	facts.visibility = await page.evaluate(() => [document.visibilityState, navigator.onLine])
	await expect.poll(() => facts.ws.includes('auth.success')).toBe(true)
	await shot(page, 'authorized-open-list')

	step('Revoke the shared project and let the existing calendar and public tabs update normally')
	await owner(userPath + '/' + readerName, 'DELETE', undefined, [204])
	await reader(`/projects/${id}`, 'GET', undefined, [403, 404])
	await expect.poll(() => facts.ws.includes('project.access.changed')).toBe(true)
	const unavailable = page.getByText('Project unavailable or archived.', { exact: true })
	await expect(unavailable).toBeVisible()
	await probe(
		'revoked calendar removes old list from both modal and DOM',
		async () => {
			await expect(modal).toHaveCount(0, { timeout: 650 })
			await expect(page.getByText(internalMinute, { exact: true })).toHaveCount(0)
		},
		async () => ({
			open: await modal.count(),
			oldTitles: await page.getByText(internalMinute, { exact: true }).count(),
			focus: await active(page),
		}),
	)
	await probe(
		'revoked calendar returns focus to Clear filter',
		() => expect(button(page, 'Clear filter')).toBeFocused({ timeout: 650 }),
		() => active(page),
	)
	await shot(page, 'week-after-revoke')
	if (await modal.count()) await page.keyboard.press('Escape')
	await button(page, 'Open Arona panel').click()
	await expect(textarea).toHaveValue(draftText)
	await button(dock, 'Minimize').click()
	await expect(page).toHaveURL(route)
	assert.equal(await root.evaluate((el) => el === document.documentElement), true)

	const publicRevoke = publicPage.waitForResponse(publicJson)
	await publicPage.bringToFront()
	await publicPage.clock.fastForward(61_000)
	assert.equal((await publicRevoke).status(), 503)
	await expect(publicEvent).toHaveCount(0)
	await expect(
		publicPage.getByRole('heading', { name: 'Not published or temporarily unavailable' }),
	).toBeVisible()
	const retry = button(publicPage, 'Retry')
	await probe(
		'public schedule hands the focused removed date back to Retry',
		() => expect(retry).toBeFocused({ timeout: 650 }),
		() => active(publicPage),
	)
	await shot(publicPage, 'public-after-revoke')
	assert.deepEqual(facts.errors, [])
	assert.deepEqual(facts.outside, [])
	assert.deepEqual(
		facts.checks.filter(({ pass }) => !pass).map(({ label }) => label),
		[],
	)
} finally {
	writeFileSync(join(evidence, 'facts.json'), JSON.stringify(facts, null, 2))
	await browser.close()
}
