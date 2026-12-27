import { chromium, firefox, webkit, expect as baseExpect } from '@playwright/test'
import assert from 'node:assert/strict'

const { LAB_LOGIN, ENGINE, BROWSER_PATH, LAB_ORIGIN: base, AUTOMATION_EVIDENCE: out } = process.env
assert.ok(LAB_LOGIN && out && /^http:\/\/127\.0\.0\.1:\d+$/.test(base))
assert.match(process.env.LAB_DATABASE, /^rehearsal_[0-9a-f]{12}_b$/)
const browser = await { chromium, firefox, webkit }[ENGINE].launch({ executablePath: BROWSER_PATH })
const expect = baseExpect.configure({ timeout: 12500 })
const plans = '/ai/automations'
async function request(path, token, body, method = body ? 'POST' : 'GET', status = 200) {
	const result = await fetch(base + '/api/v2' + path, {
		method,
		redirect: 'error',
		headers: {
			'content-type': 'application/json',
			...(token ? { Authorization: 'Bearer ' + token } : {}),
		},
		body: body && JSON.stringify(body),
	})
	assert.equal(result.status, status)
	if (status === 200) return result.json()
}

async function verify(width, height, en, owner, other) {
	const p = await browser.newPage({
		locale: en ? 'en-US' : 'zh-CN',
		timezoneId: 'Europe/London',
		viewport: { width, height },
		hasTouch: width < 500,
		isMobile: width < 500 && ENGINE !== 'firefox',
		reducedMotion: 'reduce',
		serviceWorkers: 'block',
	})
	p.setDefaultTimeout(15000)
	const errors = []
	const sent = []
	let conflict = false
	p.on('pageerror', (e) => errors.push(e.name))
	p.on('response', (res) => {
		const path = new URL(res.url()).pathname
		if (res.status() < 400 || path === '/api/v2/user/token/refresh') return
		if (conflict && res.status() === 409 && res.request().method() === 'PUT') conflict = false
		else errors.push(res.status())
	})
	await p.route('**/*', async (route) => {
		const url = new URL(route.request().url())
		if (url.origin !== base) {
			errors.push('cross origin')
			return route.abort()
		}
		if (url.pathname.endsWith('/run')) {
			sent.push(route.request().postDataJSON().request_id)
			if (sent.length === 1) {
				const response = await route.fetch({ maxRedirects: 0 })
				assert.equal(response.status(), 201)
				return route.abort('failed')
			}
		}
		return route.continue()
	})
	const loc = (k) => p.locator('[data-' + k + ']')
	const dialog = p.locator('dialog.drive-ui[open]').last()
	const label = (zh, english) => (en ? english : zh)
	const template = (i) => p.locator('[data-template="' + i + '"]')
	const save = async (method = 'POST') => {
		const response = p.waitForResponse(
			(res) => res.request().method() === method && new URL(res.url()).pathname.startsWith('/api/v2' + plans),
		)
		await loc('save').click()
		const r = await response
		assert.ok(r.ok(), 'schedule response ' + r.status())
		await expect(dialog).toHaveCount(0)
		return r.json()
	}
	async function capture(name) {
		await p.evaluate(() => document.fonts.ready)
		const overflow = await p.evaluate(() => {
			const elements = document.querySelectorAll(
				'body, .dispatch, .dispatch .station, .dispatch .log, .dispatch .actions, .dispatch .timing, .dispatch .receipt, .dispatch article, .dispatch .action, dialog[open], dialog[open] .inner, dialog[open] fieldset, dialog[open] footer, dialog[open] button',
			)
			return Array.from(elements)
				.filter((el) => el.clientWidth && el.scrollWidth > el.clientWidth + 1)
				.map((el) => [el.className, el.scrollWidth - el.clientWidth])
		})
		await p.screenshot({ path: out + '/' + width + '-' + name + '.png' })
		assert.deepEqual(overflow, [])
		assert.deepEqual(errors, [])
	}
	async function remove(path) {
		await loc('remove').click()
		await p.keyboard.press('Escape')
		await expect(loc('schedule')).toBeVisible()
		await loc('remove').click()
		await loc('confirm-remove').click()
		await expect(template(2)).toBeVisible()
		await request(path, owner, undefined, 'GET', 404)
		await expect(p.locator('.directory .record')).toHaveCount(0)
	}
	async function scopeAndRefusal() {
		await template(1).click()
		const access = (element) => element.getByRole('region', { name: label('工具范围', 'Tool access') })
		await expect(access(dialog)).toContainText(label('只读', 'Read only'))
		await expect(loc('save')).toBeDisabled()
		await dialog
			.getByRole('button', { name: label('选择或调整场景模板', 'Choose or edit a scenario') })
			.click()
		const profile = p.locator('dialog.ar-scenarios')
		await profile.getByRole('button', { name: label('允许修改', 'Allow changes') }).click()
		await profile.getByLabel(label('修改前的审核', 'Review policy')).selectOption('unattended')
		await profile.locator('[data-module=notes]').selectOption('write')
		await profile.getByLabel(label('允许使用删除工具', 'Allow deletion tools')).check()
		await profile.locator('[data-restrict]').check()
		await expect(profile.locator('[data-apply]')).toBeDisabled()
		await profile.locator('.ap-projects input[type=checkbox]').first().check()
		await profile.locator('[data-apply]').click()
		await expect(access(dialog)).toContainText(label('无人值守', 'Unattended'))
		await expect(access(dialog)).toContainText(label('删除工具', 'deletion'))
		await expect(access(dialog)).toContainText(label('仅可修改以下项目', 'Writable projects'))
		await access(dialog).scrollIntoViewIfNeeded()
		await capture('scope')
		await expect(loc('save')).toBeDisabled()
		await loc('enabled').uncheck()
		const agent = await save()
		assert.equal(agent.enabled, false)
		assert.equal(agent.options.approval, 'unattended')
		assert.equal(agent.options.write_project_ids.length, 1)
		assert.equal(agent.options.allow_delete, true)
		assert.equal(agent.options.tool_modules.notes, 'write')
		assert.equal(agent.options.tool_modules.compass, 'off')
		assert.equal(agent.options.mcp_server_ids?.length ?? 0, 0)
		await expect(access(loc('schedule'))).toContainText(label('无人值守', 'Unattended'))
		const path = plans + '/' + agent.id
		await request(path + '/run', other, { request_id: crypto.randomUUID() }, 'POST', 404)
		assert.equal((await request(path + '/runs', owner)).total, 0)
		await loc('run').click()
		await expect(loc('receipt')).toContainText(
			label('请选择可用于自动化的模型连接', 'Choose a model connection available for automations'),
		)
		const records = await request(path + '/runs', owner)
		assert.equal(records.total, 1)
		assert.equal(records.items[0].error_code, 'MODEL_NOT_CONFIGURED')
		assert.ok(!records.items[0].conversation_id)
		await loc('receipt').scrollIntoViewIfNeeded()
		await capture('denied')
		await remove(path)
	}
	async function rejectStaleEdit(path) {
		await loc('edit').click()
		await loc('prompt').fill('Keep this local draft')
		const current = await request(path, owner)
		const {
			kind,
			title,
			timezone,
			prompt,
			enabled,
			schedule,
			max_runtime_seconds,
			notify_on_success,
			notify_on_failure,
		} = current
		const response = await request(
			path,
			owner,
			{
				kind,
				title,
				timezone,
				prompt,
				enabled,
				schedule,
				max_runtime_seconds,
				notify_on_success,
				notify_on_failure,
				expected_revision: current.revision,
			},
			'PUT',
		)
		conflict = true
		await loc('save').click()
		await expect(dialog.getByRole('alert')).toContainText(label('已在别处更新', 'changed elsewhere'))
		assert.equal(conflict, false)
		await expect(loc('prompt')).toHaveValue('Keep this local draft')
		assert.equal((await request(path, owner)).revision, response.revision)
		await capture('conflict')
		p.once('dialog', (d) => d.accept())
		await p.keyboard.press('Escape')
		await expect(dialog).toHaveCount(0)
		await p.reload()
		await expect(loc('schedule')).toContainText(title)
	}
	try {
		const account = await request('/user', owner)
		if (en)
			await p.addInitScript((id) => {
				for (const suffix of ['zh-CN', 'auto', 'en'])
					localStorage.setItem('astering.ui.person.' + id + '.lang.' + suffix, 'en')
				for (const suffix of ['auto', 'light', 'dark', 'stars'])
					localStorage.setItem('astering.ui.person.' + id + '.theme.' + suffix, 'stars')
			}, account.id)
		await p.goto(base + '/automations')
		await p.locator('input[autocomplete=username]').fill('mapper')
		await p.locator('#password').fill(LAB_LOGIN)
		await p.locator('button[type=submit]').click()
		await expect(template(2)).toBeVisible()
		if (en) await expect(p.locator('html')).toHaveAttribute('data-tone', 'stars')
		await capture('home')
		if (width === 1440) {
			await p.locator('.dispatch').getByRole('button', { name: '通知设置' }).click()
			await expect(p).toHaveURL(base + '/user/settings/push')
			await p.goBack()
			await expect(template(2)).toBeVisible()
		}
		await template(2).click()
		const title = 'Shift change · ' + width + ' • 合成提醒'
		await loc('title').fill(title)
		await loc('zone').fill('Missing/Zone')
		await expect(loc('save')).toBeDisabled()
		await expect(dialog.getByRole('alert')).toContainText(label('有效的时区', 'valid time zone'))
		await loc('zone').fill('America/New_York')
		await loc('kind').selectOption('once')
		await loc('once').fill('2030-03-10T02:25')
		await expect(loc('save')).toBeDisabled()
		await loc('once').fill('2030-11-03T01:30')
		await dialog.getByLabel(label('当地时间重复出现', 'This local time occurs twice')).selectOption('1')
		await expect(dialog.locator('time')).toHaveAttribute('datetime', '2030-11-03T06:30:00.000Z')
		await loc('kind').selectOption('weekly')
		await loc('zone').fill('Asia/Shanghai')
		await loc('time').fill('16:30')
		await p.locator('[data-day="4"]').click()
		const preview = dialog.locator('time')
		await preview.scrollIntoViewIfNeeded()
		await expect(preview).toContainText('16:30')
		const predicted = Date.parse(await preview.getAttribute('datetime'))
		await capture('schedule')
		const plan = await save()
		assert.equal(plan.kind, 'reminder')
		assert.deepEqual(plan.schedule.weekdays, [1, 4])
		assert.ok(plan.next_run && !plan.options)
		assert.equal(Date.parse(plan.next_run), predicted)
		const path = plans + '/' + plan.id
		await request(path, other, undefined, 'GET', 404)
		await expect(loc('schedule')).toContainText(title)
		await expect(loc('schedule').locator('time')).toHaveAttribute('datetime', plan.next_run)
		await expect(loc('schedule')).toContainText('Asia/Shanghai')
		await capture('detail')
		await loc('toggle').press('Enter')
		await expect(loc('toggle')).toContainText(label('恢复', 'Resume'))
		await expect(loc('toggle')).toBeFocused()
		const paused = await request(path, owner)
		assert.equal(paused.next_run, null)
		await capture('pause')
		await expect(loc('schedule')).toContainText(label('恢复时不会补跑', 'Missed runs will be skipped'))
		await expect(loc('schedule').locator('time')).toHaveCount(0)
		await loc('edit').click()
		await loc('time').fill('16:45')
		await save('PUT')
		await expect(loc('schedule')).toContainText('16:45')
		await loc('toggle').press('Enter')
		await expect(loc('toggle')).toContainText(label('暂停', 'Pause'))
		await expect(loc('toggle')).toBeFocused()
		const next = (await request(path, owner)).next_run
		assert.ok(next)
		await loc('run').click()
		await expect(loc('run')).toContainText(label('重试同一次运行', 'Retry same run'))
		await loc('run').click()
		await expect(loc('receipt')).toContainText(label('已存入站内通知', 'Saved to notifications'))
		assert.equal(sent.length, 2)
		assert.equal(sent[0], sent[1])
		assert.equal((await request(path + '/runs', owner)).total, 1)
		assert.equal((await request(path, owner)).next_run, next)
		await capture('history')
		await p.reload()
		await expect(loc('history')).toHaveCount(1)
		await rejectStaleEdit(path)
		await remove(path)
		await scopeAndRefusal()
		assert.deepEqual(errors, [])
		console.log(width, 'DST preview, stale revisions, scope, missing model refusal passed')
		console.log(width, 'reminder, edit, pause, recovery, cross-account refusal and deletion passed')
	} catch (e) {
		await p.screenshot({ path: out + '/' + width + '-error.png' })
		throw e
	} finally {
		await p.close()
	}
}

try {
	const login = async (username) =>
		(await request('/login', undefined, { username, password: LAB_LOGIN })).token
	const owner = await login('mapper')
	const other = await login('editor')
	assert.equal((await request(plans, owner)).total, 0)
	for (const [width, height, en] of [
		[1440, 900, false],
		[320, 640, true],
		[390, 844, false],
	])
		await verify(width, height, en, owner, other)
} finally {
	await browser.close()
}
