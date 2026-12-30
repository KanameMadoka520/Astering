// Run with the isolated Chinese-language mapper fixture and JSON stdin from
// tools/rewrite/wellness_browser.py. No provider request is needed for this flow.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { chromium, expect as baseExpect } from '@playwright/test'

const { site, password, today, width = 1366, evidence } = JSON.parse(readFileSync(0, 'utf8'))
assert.match(site, /^http:\/\/127\.0\.0\.1:[1-9]\d+$/)
assert.equal(process.env.DATABASE_URL, undefined)
assert.ok(password && Number.isInteger(width) && width >= 320)
assert.match(today, /^\d{4}-\d{2}-\d{2}$/)
const expect = baseExpect.configure({ timeout: 10000 })
const browser = await chromium.launch({
	args: ['--disable-background-networking', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'],
})
const sleepPath = '/api/v2/wellness/sleep'
const chatPath = '/api/v2/ai/conversations'
const date = (offset) =>
	new Date(Date.parse(today + 'T00:00:00Z') + offset * 86400000).toISOString().slice(0, 10)
const button = (root, name) => root.getByRole('button', { name, exact: true })
const row = (page, id) => page.locator('[data-sleep-entry="' + id + '"]')
const form = (page) => page.locator('[data-sleep-editor]')
const field = (page, name) => form(page).locator('[name="' + name + '"]')
const plot = (page) => page.locator('.sleep .plot .column')

async function run(size) {
	const mobile = size < 600
	const contexts = []
	const errors = []
	const chatWrites = []
	const sleepWrites = []
	const day = date(-3),
		previous = date(-4)
	let stage = 'login',
		current
	async function login() {
		const context = await browser.newContext({
			baseURL: site,
			viewport: { width: size, height: mobile ? 800 : 980 },
			isMobile: mobile,
			hasTouch: mobile,
			locale: 'zh-CN',
			timezoneId: 'Asia/Shanghai',
			serviceWorkers: 'block',
		})
		contexts.push(context)
		await context.route('**/*', (route) => {
			const request = route.request()
			const url = new URL(request.url())
			if (url.protocol.startsWith('http') && url.origin !== site) {
				errors.push('external request')
				return route.abort()
			}
			if (!['GET', 'HEAD', 'OPTIONS'].includes(request.method())) {
				if (url.pathname.startsWith('/api/v2/ai/')) {
					if (url.pathname === chatPath && request.method() === 'POST') chatWrites.push('create')
					else if (!url.pathname.endsWith('/read')) {
						errors.push('unexpected AI write')
						// A broken handoff must not submit a message or change saved permissions.
						return route.abort()
					}
				}
				if (url.pathname.startsWith(sleepPath)) sleepWrites.push(request.method())
				else if (url.pathname.startsWith('/api/v2/wellness/')) errors.push('unexpected journal change')
			}
			return route.continue()
		})
		const page = await context.newPage()
		page.setDefaultTimeout(10000)
		page.on('pageerror', (err) => errors.push(err.name))
		await page.goto('/wellness')
		await page.locator('input[autocomplete=username]').fill('mapper')
		await page.locator('#password').fill(password)
		await page.locator('button[type=submit]').click()
		await expect(page.locator('.wj-meter.water')).toBeVisible()
		assert.equal(await page.evaluate(() => window.innerWidth), size)
		return page
	}

	async function shot(page, label) {
		await page.evaluate(() => document.fonts.ready)
		const metrics = await page.evaluate(() => {
			const nodes = [
				document.documentElement,
				...document.querySelectorAll(
					'.wj,.wj-page,.sleep,.sleep .overview,.sleep .wj-card,.sleep .wj-meter,.sleep .wj-record,dialog[open],dialog[open] .inner,.wj-form,.ar-composer',
				),
			]
			// The plot itself is intentionally horizontally scrollable at narrow widths.
			return nodes
				.filter((node) => node.clientWidth && node.scrollWidth > node.clientWidth + 3)
				.map((node) => [node.className, node.clientWidth, node.scrollWidth])
		})
		await page.screenshot({
			path: join(evidence, 'rest-' + size + '-' + label + '.png'),
			animations: 'disabled',
		})
		assert.deepEqual(metrics, [], label + ' fits the viewport')
	}

	async function change(page, method, id, status, trigger) {
		const path = sleepPath + (id ? '/' + id : '')
		const [response] = await Promise.all([
			page.waitForResponse((r) => r.request().method() === method && new URL(r.url()).pathname === path),
			trigger.click(),
		])
		assert.equal(response.status(), status)
		assert.match(response.headers()['cache-control'] ?? '', /no-store/)
		if (status === 409) {
			await expect(form(page).getByRole('alert')).toBeVisible()
		} else {
			await expect(page.locator('dialog[open]')).toHaveCount(0)
		}
		return status === 204 ? null : response.json()
	}
	const save = (page, id, status = id ? 200 : 201) =>
		change(page, id ? 'PUT' : 'POST', id, status, page.locator('[data-save-sleep]'))
	async function erase(page, id) {
		await row(page, id).locator('[data-delete-sleep]').click()
		await expect(page.locator('[data-confirm-sleep-delete]')).toBeEnabled()
		await change(page, 'DELETE', id, 204, page.locator('[data-confirm-sleep-delete]'))
		await expect(row(page, id)).toHaveCount(0)
	}
	async function enter(page, kind, start, end, note, score) {
		await page.locator('[data-log-sleep]').click()
		await form(page)
			.locator('[data-sleep-kind="' + kind + '"]')
			.click()
		await field(page, 'start_local').fill(start)
		await field(page, 'end_local').fill(end)
		await field(page, 'description').fill(note)
		if (score)
			await form(page)
				.locator('[data-quality="' + score + '"]')
				.click()
	}

	async function checkChat(page) {
		stage = 'draft-only Arona shortcut'
		await page.locator('.wj-tabs').getByText('日常', { exact: true }).click()
		await expect(page.locator('.wj-date input')).toHaveValue(day)
		const launch = page.locator('[data-log-with-arona]')
		const consent = page.getByRole('dialog', { name: '让阿罗娜帮我记' })
		const start = consent.locator('[data-start-wellness-chat]')
		await launch.click()
		await expect(start).toBeEnabled()
		await expect(consent).toContainText(day)
		await expect(consent).toContainText('不改已有模板')
		await expect(consent).toContainText('由你点击发送')
		await shot(page, 'consent')
		await button(consent, '取消').click()
		await expect(consent).not.toBeVisible()
		assert.deepEqual(chatWrites, [])
		await launch.click()
		await expect(start).toBeEnabled()
		const model = await consent.locator('select').inputValue()
		assert.ok(model)
		const [opened] = await Promise.all([
			page.waitForResponse((r) => r.request().method() === 'POST' && new URL(r.url()).pathname === chatPath),
			start.click(),
		])
		assert.equal(opened.status(), 201)
		assert.deepEqual(opened.request().postDataJSON(), { title: '休养生息 · ' + day })
		const { id } = await opened.json()
		assert.match(id, /^[a-f0-9-]{36}$/)
		const composer = page.locator('.ar-composer[data-voice-chat="' + id + '"]')
		await expect(composer.locator('textarea')).toHaveValue('请帮我记录 ' + day + ' 的打卡，')
		await expect(composer.locator('.ar-send')).toBeEnabled()
		await expect(page.locator('[data-wellness-scope]:visible')).toContainText('读写')
		await shot(page, 'draft')
		await composer.locator('.ar-profile').click()
		await page.locator('dialog[open] [data-scenarios]').click()
		await expect(page.locator('[data-module=wellness]')).toHaveValue('write')
		for (const key of ['project_tasks', 'compass', 'notes']) {
			await expect(page.locator('[data-module="' + key + '"]')).toHaveValue('off')
		}
		await expect(page.locator('[data-profile-model]')).toHaveValue(model)
		await expect(page.getByRole('combobox', { name: '修改前的审核' })).toHaveValue('review')
		await expect(page.getByRole('combobox', { name: '联网搜索' })).toHaveValue('off')
		await expect(page.getByRole('checkbox', { name: '允许使用删除工具' })).not.toBeChecked()
		await expect(page.getByRole('checkbox', { name: /允许子代理/ })).not.toBeChecked()
		// The temporary profile cannot survive a full document navigation.
		page.once('dialog', (dialog) => {
			if (dialog.type() !== 'beforeunload') errors.push('unexpected prompt')
			return dialog.accept()
		})
		await page.goto('/ai?chat=' + id)
		await expect(composer.locator('.ar-profile strong')).toHaveText('全权限')
		await expect(page.locator('[data-profile-restricted]')).toHaveCount(0)
		await expect(composer.locator('textarea')).toHaveValue('')
		await composer.locator('.ar-profile').click()
		await page.locator('dialog[open] [data-scenarios]').click()
		await expect(page.locator('[data-scenario]')).toHaveValue('full')
		for (const key of ['project_tasks', 'compass', 'notes', 'wellness'])
			await expect(page.locator('[data-module="' + key + '"]')).toHaveValue('write')
		await expect(page.getByRole('combobox', { name: '修改前的审核' })).toHaveValue('unattended')
		await expect(page.getByRole('combobox', { name: '联网搜索' })).toHaveValue('auto')
		await expect(page.getByRole('checkbox', { name: '允许使用删除工具' })).toBeChecked()
		await expect(page.getByRole('checkbox', { name: /允许子代理/ })).toBeChecked()
		assert.deepEqual(chatWrites, ['create'])
		console.log('PASS', size, 'consent, selected model, reviewed local draft, no send, temporary profile discarded on reload')
	}

	try {
		const owner = await login()
		current = owner
		const picked = owner.locator('.wj-date input')
		const total = owner.locator('.sleep .total strong')
		const note = '清晨自然醒，起床后精神不错'
		stage = 'wake date and overnight recording'
		await owner.locator('.wj-tabs a[href*="tab=sleep"]').click()
		await expect(owner.locator('[data-log-sleep]')).toBeVisible()
		await picked.fill(day)
		await expect(owner.locator('.sleep .wj-empty')).toBeVisible()
		await expect(owner.locator('.sleep .totals')).toContainText('仅自己可见')
		await expect(plot(owner).last()).toHaveAttribute('aria-label', new RegExp('^' + day))
		await enter(owner, 'night', date(-6) + 'T23:00', day + 'T07:00', note, 4)
		await owner.locator('[data-save-sleep]').click()
		await expect(form(owner).getByRole('alert')).toContainText('48 小时')
		assert.deepEqual(sleepWrites, [])
		await field(owner, 'start_local').fill(previous + 'T23:00')
		await expect(form(owner).locator('.interval')).toContainText('8 小时')
		await expect(form(owner).locator('.interval')).toContainText(day)
		await shot(owner, 'editor')
		const night = await save(owner)
		assert.equal(night.revision, 1)
		await expect(total).toHaveText('8 小时')
		await expect(row(owner, night.id)).toContainText(note)
		await owner.reload()
		await expect(row(owner, night.id).locator('time').first()).toHaveAttribute(
			'datetime',
			previous + 'T23:00',
		)
		await expect(picked).toHaveValue(day)

		stage = 'overlap and nap'
		await enter(owner, 'nap', day + 'T06:55', day + 'T07:30', '午饭后小睡', 2)
		assert.equal((await save(owner, null, 409)).detail, 'wellness_sleep_overlap')
		await expect(form(owner).getByRole('alert')).toContainText('重叠')
		await expect(field(owner, 'description')).toHaveValue('午饭后小睡')
		await field(owner, 'start_local').fill(day + 'T13:00')
		await field(owner, 'end_local').fill(day + 'T13:30')
		const nap = await save(owner)
		await expect(total).toHaveText('8 小时 30 分')
		await expect(owner.locator('.sleep .total')).toContainText('平均质量 3/5')
		await expect(row(owner, nap.id)).toContainText('30 分')
		await expect(plot(owner).last().locator('.bar i')).toHaveCount(2)
		await expect(plot(owner)).toHaveCount(7)

		stage = 'trend, gaps and wake-day navigation'
		await plot(owner).nth(5).click()
		await expect(picked).toHaveValue(previous)
		await expect(owner.locator('.sleep .wj-empty')).toBeVisible()
		await enter(owner, 'night', date(-5) + 'T23:15', previous + 'T06:45', '睡前读书')
		const earlier = await save(owner)
		await expect(total).toHaveText('7 小时 30 分')
		await picked.fill(day)
		await expect(total).toHaveText('8 小时 30 分')
		await expect(owner.locator('.sleep .caption')).toContainText('日均 8 小时')
		await expect(owner.locator('.sleep .caption')).toContainText('有记录的 2 天')
		await owner.locator('.sleep .history').scrollIntoViewIfNeeded()
		await shot(owner, 'seven-days')
		await owner.locator('[data-sleep-period="30"]').click()
		await expect(plot(owner)).toHaveCount(30)
		await expect(plot(owner).last()).toHaveAttribute('aria-current', 'date')
		await expect(plot(owner).last()).toBeInViewport()
		await expect(plot(owner).locator('.missing')).toHaveCount(28)
		await shot(owner, 'thirty-days')
		console.log('PASS', size, 'overnight, overlap, nap, quality, wake dates and 7/30-day averages')

		stage = 'edit, concurrent conflict and draft retention'
		await row(owner, nap.id).locator('[data-edit-sleep]').click()
		await field(owner, 'end_local').fill(day + 'T13:45')
		await form(owner).locator('[data-quality="2"]').click()
		const updated = await save(owner, nap.id)
		assert.equal(updated.revision, 2)
		await expect(total).toHaveText('8 小时 45 分')
		await expect(owner.locator('.sleep .total')).toContainText('平均质量 4/5')
		await row(owner, nap.id).locator('[data-edit-sleep]').click()
		await field(owner, 'description').fill('保留此窗口的草稿')
		const other = await login()
		current = other
		await other.goto('/wellness?tab=sleep&day=' + day)
		await row(other, nap.id).locator('[data-edit-sleep]').click()
		await field(other, 'description').fill('另一窗口的更正')
		assert.equal((await save(other, nap.id)).revision, 3)
		await expect(row(other, nap.id)).toContainText('另一窗口的更正')
		await other.context().close()
		contexts.pop()
		current = owner
		await save(owner, nap.id, 409)
		await expect(form(owner).getByRole('alert')).toContainText('变化')
		await expect(field(owner, 'description')).toHaveValue('保留此窗口的草稿')
		await shot(owner, 'conflict')
		const modal = owner.getByRole('dialog', { name: '编辑睡眠记录' })
		await button(modal, '取消').click()
		await button(modal, '继续编辑').click()
		await expect(field(owner, 'description')).toHaveValue('保留此窗口的草稿')
		await button(modal, '取消').click()
		await button(modal, '放弃修改').click()
		await owner.reload()
		await expect(row(owner, nap.id)).toContainText('另一窗口的更正')

		stage = 'confirmation, deletion and reload'
		await row(owner, nap.id).locator('[data-delete-sleep]').click()
		await button(owner.getByRole('dialog', { name: '删除睡眠记录' }), '取消').click()
		await expect(row(owner, nap.id)).toBeVisible()
		await erase(owner, nap.id)
		await expect(total).toHaveText('8 小时')
		await erase(owner, night.id)
		await expect(owner.locator('.sleep .wj-empty')).toBeVisible()
		await picked.fill(previous)
		await erase(owner, earlier.id)
		await picked.fill(day)
		await expect(plot(owner).last()).toHaveAttribute('aria-label', new RegExp('^' + day))
		await owner.reload()
		await expect(owner.locator('.sleep .wj-empty')).toBeVisible()
		await expect(plot(owner).locator('.missing')).toHaveCount(7)
		assert.deepEqual(sleepWrites, [
			'POST',
			'POST',
			'POST',
			'POST',
			'PUT',
			'PUT',
			'PUT',
			'DELETE',
			'DELETE',
			'DELETE',
		])
		console.log('PASS', size, 'correction, stale revision, retained draft, cancel, delete and reload')
		await checkChat(owner)
		assert.deepEqual(errors, [])
	} catch (error) {
		console.error('Rest check failed', size, stage, error.message.slice(0, 1200), JSON.stringify(errors))
		if (current)
			await current.screenshot({ path: join(evidence, 'rest-' + size + '-failure.png') }).catch(() => {})
		process.exitCode = 1
	} finally {
		for (const context of contexts) await context.close()
	}
}

try {
	for (const size of new Set([width, 320])) {
		await run(size)
		if (process.exitCode) break
	}
} finally {
	await browser.close()
}
