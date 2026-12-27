import { chromium, expect as baseExpect } from '@playwright/test'
import { mkdirSync, mkdtempSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import assert from 'node:assert/strict'
const { LAB_ORIGIN: base } = process.env
assert.ok(process.env.DATABASE_URL?.endsWith('/candidate') && /^http:\/\/127\.0\.0\.1:\d+$/.test(base))
const expect = baseExpect.configure({ timeout: 15000 })
const out = process.env.SHOWCASE_EVIDENCE ?? mkdtempSync('/tmp/astering-public-')
mkdirSync(out, { recursive: true })
const browser = await chromium.launch()
const secret = randomBytes(20).toString('hex')
const who = 'studio' + randomBytes(5).toString('hex')
let token, storageState
async function api(url, body, anonymous = false, status) {
	const res = await fetch(base + '/api/v2' + url, {
		method: body ? 'POST' : 'GET',
		headers: {
			'content-type': 'application/json',
			...(!anonymous && token ? { authorization: 'Bearer ' + token } : {}),
		},
		redirect: 'error',
		body: body ? JSON.stringify(body) : undefined,
	})
	if (status) {
		assert.equal(res.status, status)
		return
	}
	assert.ok(res.ok, url + ' ' + res.status)
	return res.json()
}
const login = { username: who, password: secret }
const failures = []
const attempts = []
const allowedImage = 'https://cdn.example.test/photo.png'
const png = Buffer.from(
	'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
	'base64',
)
const btn = (loc, name) => loc.getByRole('button', { name, exact: true })
async function run(w, h, project) {
	const ctx = await browser.newContext({
		storageState,
		locale: 'zh-CN',
		timezoneId: 'America/New_York',
		viewport: { width: w, height: h },
		isMobile: w < 600,
		hasTouch: w < 600,
	})
	await ctx.addCookies([
		{ url: base, name: 'cookie-test', value: 'synthetic' },
		{ url: allowedImage, name: 'cdn-cookie-test', value: 'synthetic' },
	])
	const slug = who + '-' + w
	const url = '/public/' + slug
	const page = await ctx.newPage()
	const visiblePath = base + '/p/' + slug
	const ui = page.locator('.showcase-editor')
	const button = (name) => btn(ui, name)
	const modal = page.locator('dialog[open]').last()
	const app = base + '/user/settings/showcase'
	let allowImage = false,
		seen = 0,
		stale = false
	await ctx.route('**/*', async (r) => {
		const req = r.request()
		const u = new URL(req.url())
		if (u.origin !== base) {
			if (allowImage && u.href === allowedImage) {
				const headers = await req.allHeaders()
				if (headers.cookie || headers.authorization || headers.referer) failures.push('image credentials')
				seen++
				return r.fulfill({
					status: 200,
					body: png,
					headers: { 'Access-Control-Allow-Origin': '*', 'Content-Type': 'image/png' },
				})
			}
			attempts.push(u.hostname)
			return r.abort()
		}
		if (u.pathname.startsWith('/api/') && (req.serviceWorker() || req.frame().page() !== page)) {
			const headers = await req.allHeaders()
			if (headers.cookie || headers.authorization || headers.referer || u.pathname !== '/api/v2' + url)
				failures.push('unexpected API or credentials')
			if (stale) return r.fulfill({ status: 503, contentType: 'application/problem+json', body: '{}' })
		}
		return r.continue()
	})
	const capture = async (name, where = page) => {
		await where.evaluate(() => document.fonts.ready)
		await where.waitForTimeout(140)
		await where.screenshot({ path: out + '/public-' + w + '-' + name + '.png' })
		const overflow = await where.evaluate(() =>
			[
				...document.querySelectorAll(
					'body,.mast,.showcase-editor,.showcase-editor header,.showcase-editor footer,.panel,.editor,.panel section,.actions,.summary,.shot,.scope,.publication,.banner,.entries,.publication .calendar,.calendar .tile,.calendar .days,.public-showcase,dialog[open],dialog[open] .inner,dialog[open] footer',
				),
			]
				.filter((el) => el.clientHeight && el.scrollWidth > el.clientWidth + 1)
				.map((el) => [el.className, el.scrollWidth - el.clientWidth]),
		)
		console.log(w, name, overflow)
		assert.deepEqual(overflow, [])
		assert.deepEqual(attempts, [])
		assert.deepEqual(failures, [])
	}
	const editor = async (name) => {
		if (await button('继续编辑').isVisible()) await button('继续编辑').click()
		if (name) await button(name).click()
	}
	const field = (n) => ui.getByLabel(n, { exact: true })
	let other
	try {
		page.on('pageerror', (e) => failures.push(e.name))
		await page.goto(app)
		if (!storageState) {
			await page.locator('input[autocomplete=username]').fill(who)
			await page.locator('#password').fill(secret)
			await page.locator('button[type=submit]').click()
			await page.locator('input[autocomplete=username]').waitFor({ state: 'hidden' })
		}
		if (page.url() !== app) await page.goto(app)
		await expect(ui).toBeVisible()
		await field('页面网址').fill('x')
		await expect(button('预览')).toBeDisabled()
		await field('页面网址').fill(slug)
		await field('页面标题').fill('观测员手记 · 北纬三十一度')
		await field('自我介绍').fill('在赶路与停留之间，留一点时间交流。来访之前请先确认。')
		await capture('profile')
		await editor('项目规则')
		if (!(await ui.locator('.caption').count())) {
			await field('选择项目').selectOption(String(project))
			await button('添加').click()
		}
		await field('公开别名').fill('雪线观测站')
		await ui.getByRole('combobox', { name: '可见范围' }).selectOption('busy')
		await capture('projects')
		await button('保存草稿').click()
		await expect(ui).toContainText('草稿已保存')
		await api(url, null, true, 404)
		await button('预览').click()
		await expect(button('发布')).toBeEnabled()
		await expect(ui.locator('.publication')).toContainText('忙碌')
		await expect(ui.locator('.publication')).not.toContainText('内部')
		await capture('preview')
		const clock = ui.locator('.publication .calendar')
		await clock.locator('[data-day]').nth(2).click()
		await expect(ui.locator('.publication .entries')).toContainText('全天')
		await expect(ui.locator('.publication .entries section:first-child li')).toHaveCount(1)
		await btn(clock, '全部').click()
		await editor('任务别名')
		const target = ui.getByRole('group', { name: '内部会议' })
		await target.getByLabel('任务别名').fill('开放交流')
		const hidden = ui.getByRole('group', { name: '内部名单' })
		if (!(await hidden.getByLabel('完全隐藏').isChecked())) await hidden.getByLabel('完全隐藏').check()
		await target.getByLabel('任务别名').fill('开放交流 · ' + w)
		await expect(button('发布')).toBeDisabled()
		await capture('exclusions')
		await editor('自定义正文')
		await field('正文格式').selectOption('html')
		await field('正文').fill(
			'<style>h2{border-left:6px solid #ffdf00;padding-left:9px}p{background:url(https://css.example.test/x);}</style><h2>可见日程</h2><p>{{schedule}}</p><script>window.top.location="/";</script><img src="' +
				allowedImage +
				'" onerror="alert(1)" srcset="https://blocked.example.test/srcset"><iframe src="https://blocked.example.test"></iframe><form action="/login"></form>',
		)
		await button('预览').click()
		await expect(button('发布')).toBeEnabled()
		const iframe = ui.frameLocator('iframe')
		await expect(iframe.getByText('可见日程')).toBeVisible()
		await expect(iframe.locator('body')).toContainText('开放交流 · ' + w)
		await expect(iframe.locator('script,form,iframe,img[srcset],img[onerror],img[src]')).toHaveCount(0)
		assert.equal(await ui.locator('iframe').getAttribute('sandbox'), '')
		await capture('custom')
		await button('发布').click()
		await expect(modal).toContainText('JSON')
		await capture('confirm')
		await btn(modal, '公开这份日程').click()
		await expect(modal).toHaveCount(0)
		await expect(ui).toContainText('已发布')
		const view = await api(url, null, true)
		assert.equal(view.events.length, 3)
		assert.equal(view.projects[0], '雪线观测站')
		assert.equal(view.events.filter((e) => e.all_day).length, 1)
		assert.equal(view.events.filter((e) => e.kind === 'deadline').length, 1)
		assert.ok(!/(内部|sources|project_id|task_id)/.test(JSON.stringify(view)))
		other = await ctx.newPage()
		other.on('pageerror', (e) => failures.push(e.name))
		await other.goto(visiblePath)
		const pub = other.locator('.public-showcase')
		await expect(pub.locator('.publication')).toBeVisible()
		await expect(pub).toContainText('开放交流 · ' + w)
		await expect(pub).not.toContainText('内部')
		const frame = pub.frameLocator('iframe')
		await expect(frame.getByText('可见日程')).toBeVisible()
		await capture('public', other)
		const days = pub.locator('.calendar')
		const events = pub.locator('.entries section:first-child li')
		await days.locator('[data-day]').nth(1).focus()
		await other.keyboard.press('Enter')
		await expect(events).toHaveCount(2)
		await expect(events.first()).toContainText('开放交流')
		await expect(events.last()).toContainText('13:00 截止')
		await expect(days.locator('[data-day]').nth(1)).toHaveAttribute('aria-pressed', 'true')
		await capture('tomorrow', other)
		await days.locator('[data-day]').nth(2).click()
		await expect(events).toHaveCount(1)
		await expect(events.first()).toContainText('全天')
		await expect(pub.locator('.entries .free')).toHaveCount(0)
		if (await btn(days, '后七天').count()) {
			await btn(days, '后七天').click()
			await expect(events).toHaveCount(0)
			await btn(days, '前七天').click()
		}
		await btn(days, '全部').click()
		await expect(events).toHaveCount(3)
		await expect(pub.locator('.entries')).not.toContainText('内部')
		if (w === 1366) {
			allowImage = true
			await btn(pub, '允许本次加载').click()
			await expect(frame.locator('img[src^="data:image/png"]')).toHaveCount(1)
			assert.equal(seen, 1)
			allowImage = false
			stale = true
			await other.reload()
			await expect(pub).toContainText('页面未公开')
			await expect(pub).not.toContainText('开放交流')
			stale = false
			await btn(pub, '重试').click()
			await expect(pub).toContainText('开放交流')
		}
		if (w <= 680) {
			await pub.locator('.switch button').last().click()
			await expect(pub.locator('.free').first()).toBeVisible()
			await capture('available', other)
		}
		await page.bringToFront()
		await editor('个人资料')
		await field('页面标题').fill('未公开草稿 ' + w)
		await button('保存草稿').click()
		await expect(ui).toContainText('草稿已保存')
		assert.equal((await api(url, null, true)).title, '观测员手记 · 北纬三十一度')
		await button('撤下').click()
		await btn(modal, '撤下公开页面').click()
		await expect(ui).toContainText('已撤下')
		await api(url, null, true, 404)
		await other.bringToFront()
		await other.reload()
		await expect(pub).toContainText('页面未公开')
		await capture('withdrawn', other)
		storageState = await ctx.storageState()
	} catch (e) {
		await page.screenshot({ path: out + '/public-' + w + '-error.png' })
		if (other) await other.screenshot({ path: out + '/public-' + w + '-visitor-error.png' })
		console.log('UI errors', failures, 'Other requests', attempts)
		throw e
	} finally {
		await ctx.close()
	}
}
try {
	execFileSync('python3', ['-B', '../tools/rewrite/settings/fixture.py'], { input: JSON.stringify(login) })
	token = (await api('/login', login)).token
	const p = (await api('/projects', { title: '内部档案' })).id
	const day = (offset) => new Date(Date.now() + offset * 86400000 + 8 * 3600000).toISOString().slice(0, 10)
	const stamp = (h) => day(1) + 'T' + h + ':00:00+08:00'
	for (const data of [
		{ title: '内部会议', start_date: stamp('09'), end_date: stamp('11') },
		{ title: '内部名单', start_date: stamp('15'), end_date: stamp('17') },
		{ title: '内部汇总', due_date: stamp('13') },
		{ title: '内部全天', all_day: true, all_day_start: day(2), all_day_end: day(3) },
	])
		await api('/projects/' + p + '/tasks', data)
	for (const [w, h] of [
		[1366, 720],
		[320, 640],
		[390, 844],
		[768, 915],
		[900, 845],
		[2048, 1070],
	])
		await run(w, h, p)
	console.log('Showcase checks passed')
} finally {
	await browser.close()
}
