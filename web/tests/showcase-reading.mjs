import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { chromium, firefox, webkit, expect as baseExpect } from '@playwright/test'

const { LAB_ORIGIN: base, SHOWCASE_READING_OUTPUT: output, ENGINE: engine } = process.env
assert.match(base, /^http:\/\/127\.0\.0\.1:\d+$/)
assert.ok(output)
const observe = process.env.SHOWCASE_READING_OBSERVE === '1'
const expect = baseExpect.configure({ timeout: 12_000 })
const api = base + '/api/v2'
const slug = 'observatory-visiting-hours'
const title = '山间观测站 · 对外开放日程'
const heading = '参访须知'
const projectName = '山间观测台'
const sharedProjectName = '借阅观测台'
const visitAlias = '预约参观 ObservationAppointmentWithoutSpaces ABCDEFGHIJKLM'
const privateMarker = 'PRIVATE-READING-WITNESS'
const photo = 'https://images.fixture.invalid/station.png'
const damaged = 'https://images.fixture.invalid/map.png'
const primaryCaption = '观测站屋顶与远方的山脊'
const damagedCaption = '北侧入口经石径进入；行动不便的访客请使用南侧斜坡。'
const publicationText = [
	privateMarker,
	title,
	heading,
	projectName,
	sharedProjectName,
	visitAlias,
	damagedCaption,
]
const report = { engine, checks: [] }
const content = `<h2>${heading}</h2><p>下方时段均为北京时间。预约参观请以访客公开日程为准。</p>
<figure><img src="${photo}" alt="${primaryCaption}"><figcaption>观测站南面，示意图</figcaption></figure>
<figure><img src="${damaged}" alt="${damagedCaption}" width="500" height="255"></figure>
<h3>交通提示</h3><p>长地址标识 ${'StationNorthTrail'.repeat(8)}。从南门步行约六分钟。</p>
<details><summary>访客细则</summary><p>请勿遮挡观测仪器。</p></details>`

function verify(label, pass, data) {
	report.checks.push({ label, pass, data })
	console.log(label, pass ? 'PASS' : 'FAIL', data ?? '')
	if (!pass && !observe) assert.fail(label)
}

async function call(path, { method = 'GET', body, token, status = 200 } = {}) {
	const res = await fetch(api + path, {
		method,
		redirect: 'error',
		headers: {
			'Accept-Language': 'zh-CN',
			'Content-Type': 'application/json',
			...(token ? { Authorization: 'Bearer ' + token } : {}),
		},
		body: body === undefined ? undefined : JSON.stringify(body),
	})
	const expected = Array.isArray(status) ? status : [status]
	assert.ok(
		expected.includes(res.status),
		`${method} ${path}: expected ${expected.join(' or ')}, got ${res.status}`,
	)
	return res.ok && res.status !== 204 ? res.json() : undefined
}

async function register() {
	const username = 'reading-' + randomUUID().slice(0, 8)
	const password = randomUUID() + randomUUID()
	await call('/register', {
		method: 'POST',
		body: { username, password, email: username + '@example.test' },
		status: 201,
	})
	const { token } = await call('/login', { method: 'POST', body: { username, password } })
	assert.ok(token)
	return { token, username }
}

async function setup() {
	const { token, username } = await register()
	const holder = await register()
	const own = (path, body, status = 200) => call(path, { method: 'POST', body, token, status })
	const { id } = await own('/projects', { title: privateMarker + ' PROJECT' }, 201)
	const { id: shared } = await call('/projects', {
		method: 'POST',
		body: { title: privateMarker + ' SHARED' },
		token: holder.token,
		status: 201,
	})
	const share = () =>
		call(`/projects/${shared}/users`, {
			method: 'POST',
			body: { username, permission: 0 },
			token: holder.token,
			status: 201,
		})
	const revoke = async () => {
		await call(`/projects/${shared}/users/${username}`, {
			method: 'DELETE',
			token: holder.token,
			status: 204,
		})
		await call(`/projects/${shared}`, { token, status: [403, 404] })
	}
	await share()
	await call(`/projects/${shared}`, { token })
	const hour = 3600000
	const day = 24 * hour
	const start = Math.floor((Date.now() + 8 * hour) / day) * day - 8 * hour
	const iso = (days, hours) => new Date(start + days * day + hours * hour).toISOString()
	const task = (kind, dates) =>
		own(
			'/projects/' + id + '/tasks',
			{ title: privateMarker + ' ' + kind, description: privateMarker, ...dates },
			201,
		)
	const range = (n, from, until) => ({ start_date: iso(n, from), end_date: iso(n, until) })
	const { id: appointment } = await task('APPOINTMENT', range(1, 10, 11))
	await task('BUSY', range(1, 13, 14))
	await task('EXPIRED', range(-1, 10, 11))
	await task('OUTSIDE', { due_date: iso(8, 0) })
	const { id: boundary } = await task('BOUNDARY', { due_date: iso(7, 23) })
	const draft = {
		slug,
		title,
		intro: '合成访客公告。请先核对可联系时段并预约参观；此页只显示访客允许查看的信息。',
		days: 8,
		start_hour: 9,
		end_hour: 18,
		weekdays: [0, 1, 2, 3, 4, 5, 6],
		format: 'html',
		content: '',
		custom_layout: false,
		projects: [
			{ id, alias: projectName, mode: 'busy' },
			{ id: shared, alias: sharedProjectName, mode: 'busy' },
		],
		tasks: [
			{ id: appointment, alias: visitAlias, hidden: false },
			{ id: boundary, alias: '第八天边界事项', hidden: false },
		],
	}
	return { own, draft, iso, revoke, share }
}

const browser = await { chromium, firefox, webkit }[engine].launch({
	executablePath: process.env.BROWSER_PATH,
})
report.version = browser.version()
console.log('Browser', engine, report.version)
const context = await browser.newContext({
	locale: 'zh-CN',
	timezoneId: 'America/New_York',
	viewport: { width: 320, height: 768 },
	isMobile: engine !== 'firefox',
	hasTouch: true,
	reducedMotion: 'reduce',
})
// Only suppress application registration. Playwright's global block injects
// a Navigator.serviceWorker lookup even into the opaque sandboxed frame.
await context.addInitScript(() => {
	if (window === window.top && navigator.serviceWorker)
		navigator.serviceWorker.register = async () => {
			throw new DOMException('Disabled in the isolated reading test', 'NotSupportedError')
		}
})
const page = await context.newPage()
const png = Buffer.from(
	await page.evaluate(() => {
		const canvas = document.createElement('canvas')
		canvas.width = 480
		canvas.height = 204
		const g = canvas.getContext('2d')
		g.fillStyle = '#e5eee7'
		g.fillRect(0, 0, 480, 204)
		g.fillStyle = '#d7b85c'
		g.beginPath()
		g.arc(352, 61, 28, 0, Math.PI * 2)
		g.fill()
		for (const [color, points] of [
			['#809f99', [0, 156, 107, 46, 234, 162, 291, 98, 480, 156]],
			['#324b50', [0, 142, 73, 124, 129, 165, 265, 101, 380, 173, 480, 158]],
		]) {
			g.fillStyle = color
			g.beginPath()
			g.moveTo(points[0], points[1])
			for (let i = 2; i < points.length; i += 2) g.lineTo(points[i], points[i + 1])
			g.lineTo(480, 204)
			g.lineTo(0, 204)
			g.fill()
		}
		return canvas.toDataURL('image/png').split(',')[1]
	}),
	'base64',
)
const requests = []
const unexpected = []
const errors = []
let fixPhoto = false
await context.addCookies([{ name: 'image-fixture', value: 'public-reading-probe', url: photo }])
await context.route('**/*', async (route) => {
	const req = route.request()
	const target = new URL(req.url())
	if (target.origin === base) {
		if (target.pathname.startsWith('/api/v2'))
			requests.push({ path: target.pathname, headers: await req.allHeaders() })
		return route.continue()
	}
	if (req.url() === photo || req.url() === damaged) {
		requests.push({ path: target.pathname, headers: await req.allHeaders() })
		// Synthetic response bytes. No network connection to the placeholder origin.
		return route.fulfill({
			status: 200,
			contentType: 'image/png',
			headers: { 'Access-Control-Allow-Origin': '*' },
			body: req.url() === photo || fixPhoto ? png : png.subarray(0, 25),
		})
	}
	if (['blob:', 'data:'].includes(target.protocol)) return route.continue()
	unexpected.push(target.protocol)
	return route.abort()
})
page.on('pageerror', (error) => errors.push({ name: error.name, message: error.message }))
const frame = page.frameLocator('iframe')
const publishedTitle = page.getByRole('heading', { name: title, exact: true })
const unavailable = page.getByRole('heading', { name: '页面未公开或暂时无法访问' })
const json = '/public/' + slug
const publicPath = '/p/' + slug
const shot = async (label) => page.screenshot({ path: join(output, label + '.png'), animations: 'disabled' })
const button = (parent, name) => parent.getByRole('button', { name, exact: true })
function noCredentials(items) {
	return items.every(({ headers }) => !headers.cookie && !headers.authorization && !headers.referer)
}
function normalizedFree(view) {
	return view.free.map(({ start, end }) => [start === view.generated_at ? 'now' : start, end])
}
const publicationResponse = () => page.waitForResponse((response) => response.url() === api + json)
async function expectPublicError(response, status) {
	assert.equal(response.status(), status)
	assert.match(response.headers()['cache-control'] ?? '', /no-store/i)
	const body = await response.text()
	assert.ok(
		publicationText.every((text) => !body.includes(text)),
		'the error body retains publication text',
	)
}
async function expectCleared(notice) {
	await expect(notice).toBeVisible()
	await expect(publishedTitle).toHaveCount(0)
	await expect(page.locator('.publication, iframe')).toHaveCount(0)
	await expect(page.locator('main')).not.toContainText(privateMarker)
	await expect(page).toHaveTitle('Astering')
	assert.ok(
		await page.evaluate((labels) => {
			const state = [
				document.documentElement.outerHTML,
				JSON.stringify(localStorage),
				JSON.stringify(sessionStorage),
			]
			return labels.every((label) => state.every((value) => !value.includes(label)))
		}, publicationText),
		'the browser retains publication text after clearing',
	)
}

try {
	const { own, draft, iso, revoke, share } = await setup()
	await own('/showcase/settings', draft)
	const preview = await own('/showcase/preview', draft)
	await call(json, { status: 404 })
	await own('/showcase/publish', draft)
	const published = await call(json)
	assert.deepEqual(published.events, preview.page.events)
	assert.deepEqual(normalizedFree(published), normalizedFree(preview.page))
	assert.equal(Date.parse(published.until), Date.parse(iso(8, 0)))
	assert.deepEqual(published.projects, [projectName, sharedProjectName])
	assert.deepEqual(
		published.events.map((row) => row.title),
		[visitAlias, '忙碌', '第八天边界事项'],
	)
	assert.doesNotMatch(
		JSON.stringify(published),
		/PRIVATE-READING-WITNESS|"(?:project_id|task_id|description|assignees)"\s*:/,
	)
	await page.goto(base + publicPath)
	report.initialOnlineFlag = await page.evaluate(() => navigator.onLine)
	console.log('Browser initial navigator.onLine', report.initialOnlineFlag)
	await expect(publishedTitle).toBeVisible()
	await expect(page.getByText(projectName, { exact: true }).first()).toBeVisible()
	await expect(page.getByText(sharedProjectName, { exact: true }).first()).toBeVisible()
	await expect(page.locator('main')).not.toContainText(privateMarker)
	const browse = page.locator('.calendar')
	const all = button(browse, '全部')
	const next = button(browse, '后七天')
	const previous = button(browse, '前七天')
	await expect(all).toHaveAttribute('aria-pressed', 'true')
	const firstDayWithEvents = browse.locator('button[data-day]').nth(1)
	await firstDayWithEvents.tap()
	await expect(firstDayWithEvents).toHaveAttribute('aria-pressed', 'true')
	await expect(page.getByText(visitAlias, { exact: true })).toBeVisible()
	await expect(page.getByText('第八天边界事项', { exact: true })).toHaveCount(0)
	await expect(page.getByText(/10:00.*11:00/).first()).toBeVisible()
	await next.tap()
	await expect(page.getByText('第八天边界事项', { exact: true })).toBeVisible()
	await expect(page.getByText(visitAlias, { exact: true })).toHaveCount(0)
	await previous.tap()
	await all.tap()
	await button(page, '可联系 · ' + published.free.length).tap()
	await expect(page.getByRole('heading', { name: '可联系时段' })).toBeVisible()
	await shot('01-availability-320')
	await button(page, '日程 · 3').tap()
	await page.evaluate(() => (document.documentElement.style.fontSize = '200%'))
	const bounds = await page.evaluate(() => {
		const view = innerWidth
		const selectors = ['.public-showcase', '.publication', '.calendar', '.days', '.switch', '.entries']
		const overflow = selectors.map((name) => {
			const el = document.querySelector(name)
			return [name, el.scrollWidth - el.clientWidth]
		})
		const controls = [...document.querySelectorAll('.days button, .pages button, .switch button')].map(
			(el) => {
				const rect = el.getBoundingClientRect()
				return rect.left >= 0 && rect.right <= view + 1 && el.scrollWidth <= el.clientWidth + 1
			},
		)
		const headingTop = Math.round(document.querySelector('.publication h1').getBoundingClientRect().top)
		const datesBottom = Math.round(
			document.querySelector('.publication .times').getBoundingClientRect().bottom,
		)
		return { view, overflow, controls: controls.every(Boolean), headingTop, datesBottom }
	})
	verify(
		'320px enlarged text retains visible date and schedule controls',
		bounds.view === 320 && bounds.overflow.every(([, px]) => px <= 1) && bounds.controls,
		bounds,
	)
	verify(
		'Title and time range lead the enlarged reading view',
		bounds.headingTop < 160 && bounds.datesBottom < 490,
		bounds,
	)
	await shot('02-schedule-320-200pct')
	await next.tap()
	await browse.locator('button[data-day]').first().tap()
	await expect(page.getByText('第八天边界事项', { exact: true })).toBeVisible()
	await shot('02b-date-controls-320-200pct')
	await previous.press('Enter')
	await all.tap()
	await page.setViewportSize({ width: 1366, height: 900 })
	await page.evaluate(() => document.documentElement.style.removeProperty('font-size'))
	await page.evaluate(() => {
		document.scrollingElement.scrollTo(0, 0)
		document.querySelector('.public-showcase').scrollTo(0, 0)
	})
	await shot('03-schedule-desktop')

	const revised = { ...draft, content }
	await own('/showcase/settings', revised)
	assert.equal((await call(json)).content ?? '', '')
	const customPreview = await own('/showcase/preview', revised)
	await own('/showcase/publish', revised)
	assert.equal((await call(json)).content, customPreview.page.content)
	await page.setViewportSize({ width: 320, height: 768 })
	await page.reload()
	await expect(frame.getByRole('heading', { name: heading })).toBeVisible()
	await expect(page.getByText(/默认不加载外部图片/)).toContainText('images.fixture.invalid')
	assert.equal(requests.filter(({ path }) => path.endsWith('.png')).length, 0)
	const fallback = frame.getByText(damagedCaption, { exact: true })
	verify('Unloaded image description is visible as readable text', await fallback.isVisible())
	await shot('04-images-consent-320')
	const customText = await frame.locator('html').evaluate((root) => {
		const usual = parseFloat(getComputedStyle(document.body).fontSize)
		root.style.fontSize = '200%'
		const enlarged = parseFloat(getComputedStyle(document.body).fontSize)
		const extraWidth = root.scrollWidth - root.clientWidth
		root.style.removeProperty('font-size')
		return { usual, enlarged, extraWidth }
	})
	verify(
		'Sandboxed body text honors an independent 200% root text size',
		customText.enlarged >= customText.usual * 1.99 && customText.extraWidth <= 1,
		customText,
	)
	await button(page, '允许本次加载').press('Enter')
	await expect.poll(() => requests.filter(({ path }) => path.endsWith('.png')).length).toBe(2)
	const good = frame.locator('img').filter({ hasNotText: damagedCaption }).first()
	await expect.poll(() => good.evaluate((img) => img.naturalWidth)).toBe(480)
	const retry = page.getByRole('button', { name: /^重试(?:图片)?$/ })
	verify(
		'A truncated PNG offers retry and keeps its alternative readable',
		(await retry.isVisible()) && (await fallback.isVisible()),
	)
	await shot('05-image-unavailable-320')
	if (await retry.isVisible()) {
		const visible = await fallback.evaluate((node) => {
			node.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' })
			const { left, right, top, bottom } = node.getBoundingClientRect()
			const style = getComputedStyle(node)
			const luminosity = (color) => {
				const [r, g, b] = color
					.match(/\d+/g)
					.slice(0, 3)
					.map((value) => {
						const sample = Number(value) / 255
						return sample <= 0.04045 ? sample / 12.92 : ((sample + 0.055) / 1.055) ** 2.4
					})
				return 0.2126 * r + 0.7152 * g + 0.0722 * b
			}
			const foreground = luminosity(style.color)
			const background = luminosity(style.backgroundColor)
			const contrast = (Math.max(foreground, background) + 0.05) / (Math.min(foreground, background) + 0.05)
			return { left, right, top, bottom, width: innerWidth, height: innerHeight, contrast }
		})
		verify(
			'Long image description is readable inside the narrow frame',
			visible.left >= -1 &&
				visible.right <= visible.width + 1 &&
				visible.top >= -1 &&
				visible.bottom <= visible.height + 1 &&
				visible.contrast >= 4.5,
			visible,
		)
		await shot('05b-image-description-320')
		await expect(retry).toBeFocused()
		fixPhoto = true
		await retry.press('Enter')
		await expect
			.poll(() =>
				requests
					.filter(({ path }) => path.endsWith('.png'))
					.map(({ path }) => path)
					.sort(),
			)
			.toEqual(['/map.png', '/map.png', '/station.png'])
		await expect
			.poll(() =>
				frame
					.locator('img')
					.last()
					.evaluate((img) => img.naturalWidth),
			)
			.toBe(480)
		await expect(page.locator('iframe')).toBeFocused()
	}
	await expect(frame.getByText('访客细则', { exact: true })).toBeVisible()
	await frame.getByText('访客细则', { exact: true }).click()
	await expect(frame.getByText('请勿遮挡观测仪器。', { exact: true })).toBeVisible()
	const imageRequests = requests.filter(({ path }) => path.endsWith('.png')).length
	const offline = page.getByRole('heading', { name: '当前离线' })
	await page.evaluate(() => window.dispatchEvent(new Event('offline')))
	await expectCleared(offline)
	const manual = button(page, '重试')
	if (await manual.isVisible()) {
		await manual.press('Enter')
		await expect(publishedTitle).toBeVisible()
		await expect(button(page, '允许本次加载')).toBeVisible()
		verify(
			'An offline event clears current content; retry reads anew without reusing image consent',
			requests.filter(({ path }) => path.endsWith('.png')).length === imageRequests,
		)
	} else {
		verify('The offline notice offers a manual retry', false)
		await page.evaluate(() => window.dispatchEvent(new Event('online')))
		await expect(publishedTitle).toBeVisible()
	}
	await revoke()
	const revoked = publicationResponse()
	await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
	await expectPublicError(await revoked, 503)
	await expectCleared(unavailable)
	assert.equal(requests.filter(({ path }) => path.endsWith('.png')).length, imageRequests)
	verify('Revoking the shared project withholds the publication and removes its previous rendering', true)
	await shot('06a-revoked-320')
	await share()
	const recovered = publicationResponse()
	await manual.press('Enter')
	assert.equal((await recovered).status(), 200)
	await expect(publishedTitle).toBeVisible()
	await expect(frame.getByRole('heading', { name: heading })).toBeVisible()
	await expect(button(page, '允许本次加载')).toBeVisible()
	assert.equal(requests.filter(({ path }) => path.endsWith('.png')).length, imageRequests)
	verify('Regranting access allows manual retry without reusing image consent', true)
	await shot('06b-restored-320')

	if (engine !== 'webkit') {
		await context.setOffline(true)
		await expect.poll(() => page.evaluate(() => navigator.onLine)).toBe(false)
		await expectCleared(offline)
	}
	await own('/showcase/unpublish')
	await call(json, { status: 404 })
	const reconnected = publicationResponse()
	if (engine !== 'webkit') {
		await context.setOffline(false)
		await expectPublicError(await reconnected, 404)
		verify('A real reconnect reads the withdrawn publication again', true, { status: 404 })
	} else {
		await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
		await expectPublicError(await reconnected, 404)
		verify('Refreshing reads the withdrawn publication again', true, { status: 404 })
	}
	await expectCleared(unavailable)
	assert.equal(requests.filter(({ path }) => path.endsWith('.png')).length, imageRequests)
	const publicReads = requests.filter(({ path }) => path.startsWith('/api/v2/'))
	verify(
		'Anonymous reader makes only projected reads and image requests without credentials',
		publicReads.length > 0 &&
			publicReads.every(({ path }) => path === '/api/v2' + json) &&
			noCredentials(requests) &&
			unexpected.length === 0,
		{ publicReads: publicReads.length },
	)
	assert.deepEqual(errors, [])
	await shot('06-withdrawn-320')
} finally {
	await writeFile(join(output, 'checks.json'), JSON.stringify(report, null, 2))
	await context.close()
	await browser.close()
}
