import assert from 'node:assert/strict'
import { join } from 'node:path'
import { chromium, firefox, webkit, request as apiRequest, expect as baseExpect } from '@playwright/test'

const {
	LAB_ORIGIN: origin,
	LAB_DATABASE: database,
	SHOWCASE_OUTPUT: output,
	SHOWCASE_VERSION: version,
	SHOWCASE_SUITE: suite,
	SYNTHETIC_LAB_LOGIN: password,
	ENGINE: engine,
} = process.env
assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/)
assert.match(database, /^rehearsal_[0-9a-f]{12}_b$/)
assert.ok(password && !process.env.DATABASE_URL)
const browser = await { chromium, firefox, webkit }[engine].launch({
	executablePath: process.env.BROWSER_PATH,
})
const anonymous = await apiRequest.newContext({ maxRedirects: 0 })
const expect = baseExpect.configure({ timeout: 12_000 })
const api = origin + '/api/v2'
const app = '/user/settings/showcase'
const legacy = version === 'legacy'
const slug = suite === 'editor' ? 'public-editor-witness' : 'public-privacy-witness'
const publicPath = '/p/' + slug
const jsonPath = '/public/' + slug
const title = '合成公开日程'
const button = (root, name) => root.getByRole('button', { name, exact: true })
const field = (root, name) => root.getByLabel(name, { exact: true })
const mod = (page) => page.locator('dialog[open]').last()
const interruptions = new WeakMap()
let stage = 'initial'

async function actor(username, width) {
	const context = await browser.newContext({
		locale: 'zh-CN',
		timezoneId: 'America/New_York',
		viewport: { width, height: 900 },
		isMobile: width <= 390 && engine !== 'firefox',
		hasTouch: width <= 390,
		reducedMotion: 'reduce',
		serviceWorkers: 'block',
	})
	await context.route('**/*', (route) => {
		const target = new URL(route.request().url())
		return target.origin === origin || ['blob:', 'data:'].includes(target.protocol)
			? route.continue()
			: route.abort()
	})
	let token
	if (username) {
		const login = await context.request.post(api + '/login', {
			data: { username, password },
			maxRedirects: 0,
		})
		assert.equal(login.status(), 200)
		token = (await login.json()).token
		assert.ok(token)
		const language = await context.request.patch(api + '/user/settings/general', {
			headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/merge-patch+json' },
			data: { language: 'zh-CN' },
			maxRedirects: 0,
		})
		assert.ok(language.ok() || language.status() === 304, 'language fixture: HTTP ' + language.status())
	}
	if (legacy)
		await context.addInitScript(
			({ origin, token }) => {
				if (location.origin !== origin) return
				window.TESTING = true
				localStorage.setItem('API_URL', origin)
				if (token && !sessionStorage.getItem('showcase-initialized')) {
					localStorage.setItem('token', token)
					sessionStorage.setItem('showcase-initialized', '1')
				}
			},
			{ origin, token },
		)
	const page = await context.newPage()
	page.setDefaultTimeout(13_000)
	page.on('requestfailed', (request) => {
		if (request.failure()?.errorText.includes('ERR_NETWORK_CHANGED'))
			interruptions.set(page, (interruptions.get(page) ?? 0) + 1)
	})
	const request = (path, data, method) =>
		context.request.fetch(api + path, {
			method: method ?? (data === undefined ? 'GET' : 'POST'),
			data,
			headers: token ? { Authorization: 'Bearer ' + token, 'Accept-Language': 'zh-CN' } : {},
			maxRedirects: 0,
		})
	return { context, page, request }
}

async function visit(page, path, ready) {
	for (let attempt = 0; attempt < 3; attempt++) {
		const before = interruptions.get(page) ?? 0
		try {
			await page.goto(origin + path)
			await ready?.waitFor({ timeout: 12_000 })
			return
		} catch (error) {
			if ((interruptions.get(page) ?? 0) === before && !error.message.includes('ERR_NETWORK_CHANGED'))
				throw error
			console.log(version, stage, 'ERR_NETWORK_CHANGED during read navigation')
			await page.waitForTimeout(500 * (attempt + 1))
		}
	}
	throw new Error('Loopback navigation repeatedly interrupted')
}

async function shot(page, name) {
	await page.evaluate(() => document.fonts.ready)
	const overflow = await page.evaluate(() =>
		[
			document.documentElement,
			...document.querySelectorAll('.showcase-editor,.showcase-page,.publication,.public-showcase'),
		]
			.filter((el) => el.getClientRects().length && el.scrollWidth > el.clientWidth + 1)
			.map((el) => ({ component: el.classList[0] ?? el.tagName, extra: el.scrollWidth - el.clientWidth })),
	)
	if (overflow.length) console.log(version, name, 'horizontal overflow', overflow)
	if (!legacy) assert.deepEqual(overflow, [], name)
	await page.screenshot({ path: join(output, name + '.png'), animations: 'disabled' })
}

function observe(page, path, method = 'POST') {
	const pending = page.waitForResponse(
		(response) => response.url() === api + path && response.request().method() === method,
		{ timeout: 18_000 },
	)
	void pending.catch(() => {})
	return pending
}
const publication = (path = jsonPath) =>
	anonymous.get(api + path, { headers: { 'Accept-Language': 'zh-CN' }, maxRedirects: 0 })

async function editor({ page, request }) {
	const visitor = await actor(undefined, 320)
	const published = visitor.page.getByRole('heading', { name: title, exact: true })
	const name = field(page, '页面标题')
	const address = field(page, legacy ? '页面地址' : '页面网址')
	const preview = button(page, legacy ? '预览公开效果' : '预览')
	const publish = button(page, legacy ? '发布当前预览' : '发布')
	const save = button(page, '保存草稿')
	const down = button(page, legacy ? '撤下公开页面' : '撤下')
	const content = legacy
		? page.getByPlaceholder('写一段介绍，或者使用模板占位符嵌入公开日程。')
		: field(page, '正文')
	const source = '# 合成正文\n\n这是一段合成内容，用于核对访客预览。'

	stage = 'editor-template-confirmation'
	await visit(page, app, address)
	await address.fill(slug)
	await name.fill(title)
	await expect(publish).toBeDisabled()
	if (!legacy) await button(page, '自定义正文').click()
	await content.fill(source)
	const template = button(page, legacy ? '插入日程模板' : '插入模板')
	await template.click()
	await expect(mod(page)).toBeVisible()
	await expect(mod(page)).toContainText(legacy ? '用模板替换页面正文？' : '替换自定义正文')
	await button(mod(page), '取消').click()
	await expect(content).toHaveValue(source)
	await shot(page, 'editor-custom-1366')

	stage = 'editor-preview-and-publication'
	const generated = observe(page, '/showcase/preview')
	await preview.click()
	const response = await generated
	assert.ok(response.ok())
	const pagePreview = (await response.json()).page
	assert.equal(pagePreview.title, title)
	assert.equal(pagePreview.content, source)
	await expect(page.frameLocator('iframe').getByRole('heading', { name: '合成正文' })).toBeVisible()
	assert.equal((await publication()).status(), 404)
	await expect(publish).toBeEnabled()
	await shot(page, 'editor-preview-1366')
	const posted = observe(page, '/showcase/publish')
	await publish.click()
	if (!legacy) await button(mod(page), '公开这份日程').click()
	assert.ok((await posted).ok())
	const pageLink = page.getByRole('link', { name: legacy ? /查看公开页面/ : '访问主页' })
	const botLink = page.getByRole('link', { name: legacy ? /机器人 JSON 接口/ : 'JSON' })
	await expect(pageLink).toHaveAttribute('href', new RegExp(`/p/${slug}$`))
	await expect(botLink).toHaveAttribute('href', api + jsonPath)
	const addressUsed = new URL(await pageLink.getAttribute('href'))
	if (addressUsed.origin !== origin) {
		const configured = (await (await request('/info')).json()).frontend_url
		assert.ok(legacy && configured && addressUsed.origin === new URL(configured).origin)
		console.log(version, 'configured frontend link verified; browser uses only local relay')
	}
	await visit(visitor.page, publicPath, published)
	await expect(visitor.page.frameLocator('iframe').getByRole('heading', { name: '合成正文' })).toBeVisible()
	await shot(visitor.page, 'visitor-published-320')

	stage = 'editor-draft-isolation-and-withdrawal'
	if (!legacy) await button(page, '个人资料').click()
	await name.fill('未公开的草稿标题')
	await expect(publish).toBeDisabled()
	const saved = observe(page, '/showcase/settings')
	await save.click()
	assert.ok((await saved).ok())
	await visit(visitor.page, publicPath, published)
	assert.equal((await (await publication()).json()).title, title)
	await down.click()
	await expect(mod(page)).toContainText('JSON')
	const withdrawn = observe(page, '/showcase/unpublish')
	await button(mod(page), '撤下公开页面').click()
	assert.ok((await withdrawn).ok())
	assert.equal((await publication()).status(), 404)
	await visit(visitor.page, publicPath, visitor.page.getByRole('heading', { name: /页面未发布|页面未公开/ }))
	await expect(name).toHaveValue('未公开的草稿标题')
	await shot(visitor.page, 'visitor-withdrawn-320')
	await visitor.context.close()
	console.log(
		version,
		'preview gate and isolated body, draft changes kept private, withdrawal dialog and real anonymous 404',
	)

	stage = 'editor-narrow-preview'
	await page.setViewportSize({ width: 320, height: 900 })
	await expect(name).toBeVisible()
	await shot(page, 'editor-edit-320')
	const narrow = observe(page, '/showcase/preview')
	await preview.click()
	assert.ok((await narrow).ok())
	await expect(page.frameLocator('iframe').getByRole('heading', { name: '合成正文' })).toBeVisible()
	await shot(page, 'editor-preview-320')
	if (!legacy) {
		await expect(name).toBeHidden()
		await button(page, '继续编辑').click()
	}
	await expect(name).toHaveValue('未公开的草稿标题')
	await page.setViewportSize({ width: 1366, height: 900 })
	console.log(version, '320px editor preview and saved draft verified')

	stage = 'editor-unsaved-navigation'
	await name.fill('退出时不会被保存的草稿')
	const account = page.locator(legacy ? '.navbar .username-dropdown-trigger' : '.mast .identity')
	async function leave(discard) {
		if (legacy) {
			await page.locator('a[href="/user/settings/general"]').first().click()
			const confirmation = page.getByRole('dialog', { name: '不保存就离开？' })
			await expect(confirmation).toBeVisible()
			await button(confirmation, discard ? '放弃更改并离开' : '留在此页').click()
		} else {
			await account.click()
			const answer = page.waitForEvent('dialog')
			const navigating = button(page, '个人设置').click()
			const confirm = await answer
			assert.equal(confirm.type(), 'confirm')
			assert.match(confirm.message(), /未保存/)
			if (discard) await confirm.accept()
			else await confirm.dismiss()
			await navigating
		}
	}
	await leave(false)
	await expect(page).toHaveURL(/\/user\/settings\/showcase$/)
	await expect(name).toHaveValue('退出时不会被保存的草稿')
	await leave(true)
	await expect(page).toHaveURL(/\/user\/settings\/general$/)
	await page.goBack()
	await expect(name).toHaveValue('未公开的草稿标题')

	stage = 'editor-real-account-change'
	await name.fill(title)
	const prepared = observe(page, '/showcase/preview')
	await preview.click()
	assert.ok((await prepared).ok())
	const restored = observe(page, '/showcase/publish')
	await publish.click()
	if (!legacy) await button(mod(page), '公开这份日程').click()
	assert.ok((await restored).ok())
	await expect(down).toBeVisible()
	await name.fill('未公开的草稿标题')
	const privateSave = observe(page, '/showcase/settings')
	await save.click()
	assert.ok((await privateSave).ok())
	await account.click()
	const signedOut = observe(page, '/logout')
	if (legacy)
		await page
			.locator('.dropdown-item')
			.filter({ hasText: /^(Logout|注销)$/ })
			.click()
	else await page.getByRole('button', { name: /^(Sign out|退出登录)$/ }).click()
	assert.ok((await signedOut).ok())
	const login = page.locator('input[autocomplete=username]:visible')
	await login.waitFor()
	const oldSession = await request('/showcase/settings')
	assert.equal(oldSession.status(), 401)
	const signIn = observe(page, '/login')
	await login.fill('reader')
	await page.locator('#password').fill(password)
	await page.getByRole('button', { name: /^(Login|Sign in|登录)$/ }).click()
	assert.ok((await signIn).ok())
	await account.waitFor()
	await visit(page, app, address)
	await expect(address).not.toHaveValue(slug)
	await expect(name).not.toHaveValue('未公开的草稿标题')
	await expect(down).toHaveCount(0)
	const stillPublic = await publication()
	assert.equal(stillPublic.status(), 200)
	assert.equal((await stillPublic.json()).title, title)
	console.log(
		version,
		'unsaved draft can be retained or discarded; account change clears prior owner controls and draft while anonymous access remains',
	)
}

const hour = 3_600_000
const day = 24 * hour
const shanghai = 8 * hour
const shanghaiMidnight = (instant) => Math.floor((instant + shanghai) / day) * day - shanghai
const civil = shanghaiMidnight(Date.now()) + 2 * day
// Keep the contact day in the future across preview and publish. Today's
// contact window legitimately starts at each request's current server time.
const contactWeekday = new Date(civil + shanghai).getUTCDay()
const time = (h) => new Date(civil + h * hour).toISOString()
const internal = {
	project: 'PRIVATE-FIXTURE-ALPHA',
	shared: 'PRIVATE-FIXTURE-BETA',
	unlisted: 'PRIVATE-FIXTURE-UNLISTED',
	event: 'PRIVATE-FIXTURE-EVENT',
	deadline: 'PRIVATE-FIXTURE-DEADLINE',
	midnight: 'PRIVATE-FIXTURE-MIDNIGHT',
	hidden: 'PRIVATE-FIXTURE-HIDDEN',
	retained: 'PRIVATE-FIXTURE-SHARED',
	absent: 'PRIVATE-FIXTURE-OUTSIDE',
	notes: 'PRIVATE-FIXTURE-DESCRIPTION',
}
const visible = {
	project: '山间工作台',
	shared: '暂借观测台',
	event: '公开时段甲',
	deadline: '公开截止乙',
	midnight: '午夜交接',
}

async function create(request, path, item) {
	const result = await request(path, item)
	assert.equal(result.status(), 201, path)
	return (await result.json()).id
}

function assertPublic(view) {
	assert.equal(view.timezone, 'Asia/Shanghai')
	assert.equal(view.title, title)
	assert.doesNotMatch(
		JSON.stringify(view),
		/PRIVATE-FIXTURE|"(?:sources|project_id|task_id|description|assignees)"\s*:/,
	)
	assert.deepEqual(new Set(view.projects), new Set([visible.project, visible.shared]))
	const today = shanghaiMidnight(Date.parse(view.generated_at))
	assert.ok(today < civil && civil < today + 7 * day)
	assert.equal(Date.parse(view.until), today + 7 * day)
	const slot = view.events.find((event) => event.title === visible.event)
	const deadline = view.events.find((event) => event.title === visible.deadline)
	const midnight = view.events.find((event) => event.title === visible.midnight)
	const busy = view.events.find((event) => event.title === '忙碌')
	assert.equal(view.events.length, 4)
	assert.equal(slot.kind, 'busy')
	assert.equal(Date.parse(slot.start), Date.parse(time(10)))
	assert.equal(Date.parse(slot.end), Date.parse(time(11)))
	assert.equal(busy.kind, 'busy')
	assert.equal(Date.parse(busy.start), Date.parse(time(12)))
	assert.equal(Date.parse(busy.end), Date.parse(time(13)))
	assert.equal(deadline.kind, 'deadline')
	assert.equal(Date.parse(deadline.start), Date.parse(time(15)))
	assert.equal(midnight.kind, 'deadline')
	assert.equal(Date.parse(midnight.start), civil)
	assert.equal(Date.parse(midnight.end), civil)
	assert.deepEqual(
		view.free.map(({ start, end }) => [Date.parse(start), Date.parse(end)]),
		[
			[9, 10],
			[11, 12],
			[13, 21],
		].map((interval) => interval.map((h) => Date.parse(time(h)))),
	)
	assert.ok(
		view.free.some(
			(interval) =>
				Date.parse(interval.start) <= Date.parse(time(15)) && Date.parse(interval.end) > Date.parse(time(15)),
		),
	)
}

async function privacy(owner) {
	stage = 'privacy-project-task-seed'
	const { page, request } = owner
	const second = await actor('reader', 390)
	const primary = await create(request, '/projects', { title: internal.project })
	const unlisted = await create(request, '/projects', { title: internal.unlisted })
	const shared = await create(second.request, '/projects', { title: internal.shared })
	assert.equal(
		(await second.request('/projects/' + shared + '/users', { username: 'mapper', permission: 0 })).status(),
		201,
	)
	assert.ok((await request('/projects/' + shared)).ok())
	const task = (p, label, dates, who = request) =>
		create(who, '/projects/' + p + '/tasks', { title: label, description: internal.notes, ...dates })
	const slot = (start, end) => ({ start_date: time(start), end_date: time(end) })
	const event = await task(primary, internal.event, slot(10, 11))
	const hidden = await task(primary, internal.hidden, slot(11, 12))
	const deadline = await task(primary, internal.deadline, { due_date: time(15) })
	const midnight = await task(primary, internal.midnight, { due_date: time(0) })
	await task(shared, internal.retained, slot(12, 13), second.request)
	await task(unlisted, internal.absent, slot(13, 14))
	const draft = {
		slug,
		title,
		days: 7,
		start_hour: 9,
		end_hour: 21,
		weekdays: [contactWeekday],
		format: 'markdown',
		intro: '',
		content: '',
		custom_layout: false,
		projects: [
			{ id: primary, alias: visible.project, mode: 'busy' },
			{ id: shared, alias: visible.shared, mode: 'busy' },
		],
		tasks: [
			{ id: event, alias: visible.event, hidden: false },
			{ id: hidden, alias: '', hidden: true },
			{ id: deadline, alias: visible.deadline, hidden: false },
			{ id: midnight, alias: visible.midnight, hidden: false },
		],
	}
	assert.ok((await request('/showcase/settings', draft)).ok())
	assert.equal((await publication()).status(), 404)

	stage = 'privacy-preview-and-public-projection'
	const previewButton = button(page, legacy ? '预览公开效果' : '预览')
	await visit(page, app, previewButton)
	const made = observe(page, '/showcase/preview')
	await previewButton.click()
	const result = await made
	assert.ok(result.ok())
	const generated = await result.json()
	assertPublic(generated.page)
	assert.ok(generated.sources.some((source) => source.id === event && source.title === internal.event))
	const preview = page.locator(legacy ? '.preview-panel .showcase-page' : '.visitor article.publication')
	await expect(preview).toContainText(visible.event)
	await expect(preview).not.toContainText('PRIVATE-FIXTURE')
	await shot(page, 'privacy-preview-1366')
	const posted = observe(page, '/showcase/publish')
	await button(page, legacy ? '发布当前预览' : '发布').click()
	if (!legacy) await button(mod(page), '公开这份日程').click()
	assert.ok((await posted).ok())
	const response = await publication()
	assert.equal(response.status(), 200)
	assert.match(response.headers()['cache-control'], /no-store/i)
	const published = await response.json()
	assertPublic(published)
	assert.deepEqual(published.events, generated.page.events)
	assert.deepEqual(published.free, generated.page.free)
	console.log(
		version,
		'same preview and anonymous projection, aliases and deadlines match actual calendar, no internal names or fields',
	)

	await witnessVisitor(second, request, shared)
}

async function witnessVisitor(second, request, shared) {
	stage = 'privacy-signed-and-anonymous-visit'
	const outsider = await actor(undefined, 320)
	const visitor = outsider.page
	await visitor.clock.install()
	await second.context.addCookies([{ name: 'showcase_fixture', value: 'public-read-canary', url: origin }])
	const observed = new Map()
	for (const [label, client] of [
		['visitor', visitor],
		['other signed account', second.page],
	]) {
		const record = async (req) => {
			if (req.url() !== api + jsonPath) return
			client.off('request', record)
			const headers = await req.allHeaders()
			observed.set(label, {
				cookie: Boolean(headers.cookie),
				canary: Boolean(headers.cookie?.includes('showcase_fixture=')),
				authorization: Boolean(headers.authorization),
				referer: Boolean(headers.referer),
			})
		}
		client.on('request', record)
		await visit(client, publicPath, client.getByRole('heading', { name: title }))
		await expect(client.getByText(visible.event, { exact: true }).first()).toBeVisible()
		await expect(client.locator('main').getByText(/PRIVATE-FIXTURE/)).toHaveCount(0)
		const body = await client.locator('main').textContent()
		assert.match(body, /北京时间/)
		assert.match(body, /10:00.*11:00/s)
	}
	await expect.poll(() => observed.size).toBe(2)
	assert.equal(observed.get('visitor').authorization, false)
	if (!legacy) {
		assert.deepEqual(observed.get('visitor'), {
			cookie: false,
			canary: false,
			authorization: false,
			referer: false,
		})
		assert.deepEqual(observed.get('other signed account'), {
			cookie: false,
			canary: false,
			authorization: false,
			referer: false,
		})
	} else
		console.log(
			version,
			'signed public request includes cookies:',
			observed.get('other signed account').cookie,
		)
	await visitor.bringToFront()
	await shot(visitor, 'privacy-visitor-320')
	if (!legacy) {
		const byDay = (start) => visitor.locator(`button[data-day="${start}"]`)
		const atMidnight = visitor.getByText(visible.midnight, { exact: true })
		await byDay(civil - day).tap()
		await expect(atMidnight).toHaveCount(0)
		await byDay(civil).tap()
		await expect(atMidnight).toBeVisible()
		await expect(atMidnight.locator('..').getByText(/00:00/)).toBeVisible()
		await shot(visitor, 'privacy-shanghai-midnight-320')
		await button(visitor, '全部').tap()
		console.log(version, 'New York browser puts the Shanghai midnight deadline on the correct civil day')
	}

	stage = 'privacy-project-revocation'
	const gone = await second.request('/projects/' + shared + '/users/mapper', undefined, 'DELETE')
	assert.equal(gone.status(), 204)
	assert.ok([403, 404].includes((await request('/projects/' + shared)).status()))
	const redacted = await publication()
	assert.equal(redacted.status(), 503)
	assert.doesNotMatch(
		await redacted.text(),
		new RegExp(`PRIVATE-FIXTURE|${visible.project}|${visible.shared}`),
	)
	const refreshed = observe(visitor, jsonPath, 'GET')
	await visitor.clock.fastForward(61_000)
	assert.equal((await refreshed).status(), 503)
	const unavailable = visitor.getByRole('heading', { name: /页面未发布|页面未公开/ })
	if (legacy) {
		await expect(visitor.getByRole('heading', { name: title })).toBeVisible()
		console.log(
			version,
			'already open page retains its last public rendering after a real 503; reloading discards it',
		)
		await visit(visitor, publicPath, unavailable)
	}
	await expect(unavailable).toBeVisible()
	await expect(visitor.getByText(visible.shared, { exact: true })).toHaveCount(0)
	await expect(visitor.getByText(visible.event, { exact: true })).toHaveCount(0)
	await shot(visitor, 'privacy-revoked-project-320')
	assert.equal(
		(await second.request('/projects/' + shared + '/users', { username: 'mapper', permission: 0 })).status(),
		201,
	)
	assertPublic(await (await publication()).json())
	await visit(visitor, publicPath, visitor.getByRole('heading', { name: title }))

	stage = 'privacy-hidden-and-offline'
	if (!legacy) {
		await visitor.evaluate(() => {
			Object.defineProperty(document, 'hidden', { value: true, configurable: true })
			document.dispatchEvent(new Event('visibilitychange'))
		})
		await expect(visitor.getByRole('heading', { name: title })).toHaveCount(0)
		await visitor.evaluate(() => {
			Reflect.deleteProperty(document, 'hidden')
			document.dispatchEvent(new Event('visibilitychange'))
		})
		await expect(visitor.getByRole('heading', { name: title })).toBeVisible()
		await outsider.context.setOffline(true)
		await expect.poll(() => visitor.evaluate(() => navigator.onLine)).toBe(false)
		await expect(visitor.getByRole('heading', { name: title })).toHaveCount(0)
		await expect(visitor.getByRole('status')).toContainText('当前离线')
		await expect(visitor).toHaveTitle('Astering')
		await shot(visitor, 'privacy-offline-320')
		assert.equal(
			(await second.request('/projects/' + shared + '/users/mapper', undefined, 'DELETE')).status(),
			204,
		)
		const reconnected = observe(visitor, jsonPath, 'GET')
		await outsider.context.setOffline(false)
		assert.equal((await reconnected).status(), 503)
		await expect(unavailable).toBeVisible()
		await expect(visitor.getByRole('heading', { name: title })).toHaveCount(0)
		assert.equal(
			(
				await second.request('/projects/' + shared + '/users', { username: 'mapper', permission: 0 })
			).status(),
			201,
		)
		const retry = observe(visitor, jsonPath, 'GET')
		await button(visitor, '重试').click()
		assert.equal((await retry).status(), 200)
		await expect(visitor.getByRole('heading', { name: title })).toBeVisible()
		console.log(
			version,
			'hidden and offline tabs remove previous content and title; reconnect reads real 503 after revocation and retry shows restored 200',
		)
	}

	stage = 'privacy-independent-account-cannot-withdraw'
	const others = await second.request('/showcase/settings')
	assert.ok(others.ok())
	assert.equal((await others.json()).published, null)
	assert.ok((await second.request('/showcase/unpublish', {})).ok())
	assert.equal((await publication()).status(), 200)
	await visit(second.page, app, field(second.page, legacy ? '页面地址' : '页面网址'))
	await expect(field(second.page, legacy ? '页面地址' : '页面网址')).not.toHaveValue(slug)
	await second.context.close()
	await outsider.context.close()
	console.log(
		version,
		'removed membership withholds the entire public projection; second account cannot withdraw owner publication',
	)
}

try {
	const owner = await actor('mapper', 1366)
	await { editor, privacy }[suite](owner)
	await owner.context.close()
} catch (error) {
	// Playwright errors can include inputs and request addresses.
	const callsite = error.stack?.split('\n').find((line) => /showcase-flow\.mjs:\d+:\d+/.test(line))
	console.error(version, suite, stage, error.name, callsite || '')
	process.exitCode = 1
} finally {
	await anonymous.dispose()
	await browser.close()
}
