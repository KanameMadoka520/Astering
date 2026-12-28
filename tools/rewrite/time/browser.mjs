// Real loopback Rust and Svelte in isolated, synthetic stores. Do not stub the
// site modules, entry APIs or change events. No identity data is written to disk.
import { chromium, expect as baseExpect } from '@playwright/test'
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { mkdirSync } from 'node:fs'

const { LAB_ORIGIN: home, LAB_DISABLED: disabled, TIME_EVIDENCE: out } = process.env
for (const origin of [home, disabled]) assert.ok(/^http:\/\/127\.0\.0\.1:\d+$/.test(origin))
assert.notEqual(home, disabled)
mkdirSync(out, { recursive: true, mode: 0o700 })
const expect = baseExpect.configure({ timeout: 15_000 })
const button = (where, name) => where.getByRole('button', { name, exact: true })
const entries = '/time-entries'
async function member(language) {
	const credentials = {
		username: 'time' + randomBytes(6).toString('hex'),
		password: randomBytes(20).toString('hex'),
	}
	let token
	async function api(path, body, method) {
		const response = await fetch(home + '/api/v2' + path, {
			method: method ?? (body ? 'POST' : 'GET'),
			redirect: 'error',
			headers: {
				Origin: home,
				'Content-Type': 'application/json',
				...(token && { Authorization: 'Bearer ' + token }),
			},
			body: body && JSON.stringify(body),
		})
		assert.ok(response.ok, 'HTTP ' + response.status + ' for synthetic setup')
		if (response.status !== 204) return response.json()
	}
	const { id } = await api('/register', {
		...credentials,
		language,
		email: credentials.username + '@example.test',
	})
	token = (await api('/login', credentials)).token
	return { id, credentials, api }
}

const browser = await chromium.launch({ args: ['--disable-background-networking'] })
async function run(width, height) {
	const mobile = width === 320
	const zh = mobile
	const locale = zh ? 'zh-CN' : 'en'
	const t = (a, b) => (zh ? a : b)
	const owner = await member(locale),
		reader = await member(locale)
	const project = await owner.api('/projects', { title: t('协作项目', 'Cooperative project') })
	const root = '/projects/' + project.id
	await owner.api(root + '/users', { username: reader.credentials.username, permission: 0 })
	const task = await owner.api(root + '/tasks', { title: t('工时核对', 'Time audit') })
	const peerTimer = await owner.api(entries, {
		project_id: project.id,
		comment: 'Peer entry',
	})

	async function visit(origin, open) {
		const errors = [],
			writes = []
		let holdUpdate
		let attempts = 0
		const context = await browser.newContext({
			viewport: { width, height },
			isMobile: mobile,
			hasTouch: mobile,
			locale: zh ? 'zh-CN' : 'en-US',
			serviceWorkers: 'block',
		})
		const page = await context.newPage()
		const modal = page.locator('dialog[open]').last()
		const table = page.locator('.integral article')
		const summary = page.locator('.integral .summary')
		const edit = t('编辑', 'Edit'),
			create = t('记录工时', 'Log time'),
			save = t('保存工时', 'Save time')
		const remark = t('备注', 'Comment')
		const select = async () => {
			await modal.locator('select').selectOption({ label: '#' + project.id + ' · ' + project.title })
		}
		const capture = async (label) => {
			await page.evaluate(() => document.fonts.ready)
			const wide = await page.evaluate(() =>
				Array.from(
					document.querySelectorAll(
						'html,.integration,.integral,.integral section,dialog[open],dialog .inner',
					),
				)
					.filter((el) => el.scrollWidth > el.clientWidth + 1)
					.map((el) => el.tagName + '.' + el.className),
			)
			assert.deepEqual(wide, [])
			assert.deepEqual(errors, [])
			await page.screenshot({ path: out + '/time-' + width + '-' + label + '.png' })
		}
		page.setDefaultTimeout(15000)
		page.on('pageerror', (e) => errors.push(e.name))
		await page.route('**/*', async (route) => {
			const req = route.request()
			const url = new URL(req.url())
			if (url.origin !== origin) {
				errors.push('external address')
				return route.abort()
			}
			if (url.pathname.startsWith('/api/v2/time-entries')) {
				attempts++
				if (req.method() !== 'GET') {
					const tag = req.headers()['if-match']
					writes.push({
						method: req.method(),
						guarded: Boolean(tag) || req.headers()['if-none-match'] === '*',
					})
					if (req.method() === holdUpdate?.method) {
						const pending = holdUpdate
						holdUpdate = undefined
						pending.arrived = true
						await pending.promise
					}
				}
			}
			return route.continue()
		})
		await page.routeWebSocket(/.*/, (socket) => {
			if (new URL(socket.url()).origin === origin.replace(/^http:/, 'ws:')) socket.connectToServer()
			else {
				errors.push('external socket')
				void socket.close()
			}
		})
		try {
			const link = origin + '/time-tracking'
			await page.goto(link)
			await page.locator('input[autocomplete=username]:visible').fill(reader.credentials.username)
			await page.locator('#password').fill(reader.credentials.password)
			await page.locator('button[type=submit]').click()
			await page.locator('input[autocomplete=username]').waitFor({ state: 'hidden' })
			if (!page.url().includes('/time-tracking')) await page.goto(link)
			const menu = button(page, t('打开导航', 'Open navigation'))
			const navigation = page.locator('a[href="/time-tracking"]')
			if (!open) {
				await expect(
					page.getByText(t('此站点未开放工时追踪。', 'Time tracking is unavailable on this site.')),
				).toBeVisible()
				if (mobile) await menu.click()
				await expect(navigation).toHaveCount(0)
				if (mobile) await page.keyboard.press('Escape')
				assert.equal(attempts, 0)
				await capture('disabled')
				console.log('PASS', width, 'disabled module omits navigation and sends zero time requests')
				return
			}
			await expect(table).toHaveCount(1)
			if (mobile) await menu.click()
			await navigation.filter({ visible: true }).first().click()
			await expect(table).toContainText('Peer entry')
			await expect(summary).toContainText(t('当前没有运行中的计时器', 'No active timer'))
			await expect(button(table, edit)).toHaveCount(0)
			await expect(button(table, t('删除', 'Delete'))).toHaveCount(0)
			console.log('PASS', width, 'navigation, readable peer timer excluded from the personal controls')
			await button(page, create).click()
			await select()
			await modal.getByLabel(remark).fill('My first entry')
			await button(modal, t('补上到现在的工时', 'Fill until now')).click()
			await capture('project-form')
			await button(modal, save).click()
			await expect(table).toHaveCount(2)
			await expect(button(page, edit)).toHaveCount(1)
			await button(page, edit).click()
			await modal.getByLabel(remark).fill('Slow update')
			const pending = { method: 'PUT', ...Promise.withResolvers() }
			holdUpdate = pending
			try {
				await button(modal, save).click()
				await expect.poll(() => pending.arrived).toBe(true)
				await modal.getByLabel(remark).fill('Later draft')
			} finally {
				pending.resolve()
			}
			await expect(table.filter({ hasText: 'Slow update' })).toHaveCount(1)
			await expect(modal.getByLabel(remark)).toHaveValue('Later draft')
			await expect(modal.getByRole('status')).toContainText(t('仍在草稿中', 'newer edits'))
			await capture('later-draft')
			await button(modal, save).click()
			await expect(modal).toHaveCount(0)
			await expect(table.filter({ hasText: 'Later draft' })).toHaveCount(1)
			await button(page, edit).click()
			await expect(modal.getByLabel(remark)).toHaveValue('Later draft')
			console.log('PASS', width, 'delayed PUT preserves later draft and reuses the saved revision')
			await modal.getByLabel(remark).fill('Moved to task')
			const search = modal.getByLabel(t('归属任务', 'Book to task'))
			await search.fill(task.title)
			await search.press('Enter')
			await button(modal, '#' + task.id + ' · ' + task.title).click()
			await button(modal, save).click()
			await expect(table.filter({ hasText: 'Moved to task' })).toContainText(task.title)
			const own = (await reader.api('/tasks/' + task.id + entries)).items
			assert.equal(own.length, 1)
			assert.equal(own[0].user_id, reader.id)
			assert.equal(own[0].comment, 'Moved to task')
			await capture('members')
			await button(page, t('筛选', 'Filters')).click()
			const find = modal.getByLabel(t('筛选成员', 'Filter people'))
			await find.fill(owner.credentials.username)
			await find.press('Enter')
			await expect(
				modal.locator('.options button').filter({ hasText: '@' + owner.credentials.username }),
			).toHaveCount(1)
			await find.clear()
			await expect(modal.locator('.options')).toHaveCount(0)
			await button(modal, t('近 7 天', 'Last 7 days')).click()
			await button(modal, t('只看自己的工时', 'Only my entries')).click()
			await select()
			await button(modal, t('应用筛选', 'Apply filters')).click()
			await expect(table).toHaveCount(1)
			await expect(table).toContainText('Moved to task')
			const query = (name) => new URL(page.url()).searchParams.get(name)
			assert.equal(query('project'), String(project.id))
			assert.equal(query('user'), reader.credentials.username)
			await page.reload()
			await expect(table).toHaveCount(1)
			await expect(table).toContainText('Moved to task')
			await button(page, t('筛选', 'Filters')).click()
			await expect(modal.locator('select')).toHaveValue(String(project.id))
			await expect(modal).toContainText(reader.credentials.username)
			await button(modal, t('不限日期', 'All dates')).click()
			for (const date of await modal.getByPlaceholder('YYYY-MM-DD').all()) await expect(date).toHaveValue('')
			await button(modal, t('应用筛选', 'Apply filters')).click()
			await expect.poll(() => query('from')).toBe('')
			assert.equal(query('to'), '')
			await expect(table).toHaveCount(1)
			console.log(
				'PASS',
				width,
				'member search cleared, project and user URL reload, both date bounds cleared',
			)
			await button(page, edit).click()
			await modal.getByLabel(remark).fill('Must not overwrite')
			await reader.api(entries + '/' + own[0].id, { ...own[0], comment: 'Other session' }, 'PUT')
			await button(modal, save).click()
			await expect(modal.getByRole('alert')).toContainText(t('已在别处变更', 'changed elsewhere'))
			await capture('stale')
			await modal.getByText(t('关闭', 'Close'), { exact: true }).click()
			await expect(table).toContainText('Other session')
			await button(page, t('删除', 'Delete')).click()
			await button(modal, t('确认删除', 'Delete')).click()
			await expect(table).toHaveCount(0)
			assert.equal((await owner.api('/tasks/' + task.id + entries)).total, 0)
			console.log(
				'PASS',
				width,
				'read-level member, cross-target edit, peer privacy, filters, stale edit and delete',
			)

			const start = async (label) => {
				await button(page, create).click()
				await select()
				await modal.getByLabel(remark).fill(label)
				await modal.getByLabel(t('持续计时', 'Run timer'), { exact: false }).check()
				await button(modal, t('开始计时', 'Start timer')).click()
			}
			const active = async () =>
				(
					await reader.api(
						entries + '?filter=' + encodeURIComponent('user_id = ' + reader.id + ' && end_time = null'),
					)
				).items
			const stop = button(page, t('停止计时', 'Stop timer'))
			const change = button(modal, t('切换计时', 'Switch timer'))
			await start('Watch A')
			await expect(stop).toBeEnabled()
			await expect(table).toContainText('Watch A')
			const first = (await active())[0]
			await expect(summary.locator('.live strong')).not.toContainText('00:00:00')
			await capture('running')
			// A clock behind the server exposes the same repair affordance as a legacy future start.
			await page.clock.setFixedTime(new Date(Date.now() - 60000))
			await button(summary, t('更正起点', 'Correct start time')).click()
			await button(modal, save).click()
			await expect(modal.getByRole('alert')).toContainText(
				t('计时起点不能晚于当前时间', 'cannot start in the future'),
			)
			await modal
				.getByLabel(t('开始时间', 'Start time'))
				.fill(new Date(Date.now() - 120000).toISOString().slice(0, 19))
			await button(modal, save).click()
			await expect(modal).toHaveCount(0)
			const corrected = (await active())[0]
			assert.equal(corrected.id, first.id)
			assert.ok(Date.parse(corrected.start_time) < Date.parse(first.start_time))
			await page.clock.setFixedTime(new Date())
			console.log('PASS', width, 'clock skew warning, invalid start blocked, targeted correction')
			await start('Watch B')
			await expect(modal).toContainText('#' + first.id)
			await change.click()
			await expect(modal).toHaveCount(0)
			await expect(table).toHaveCount(2)
			const fresh = await active()
			assert.equal(fresh.length, 1)
			assert.notEqual(fresh[0].id, first.id)
			await start('Stale switch')
			await expect(modal).toContainText('#' + fresh[0].id)
			const external = await reader.api(entries, { project_id: project.id, comment: 'Watch C' })
			await expect(table.filter({ hasText: 'Watch C' })).toHaveCount(1)
			await expect(modal).toContainText('#' + fresh[0].id)
			await change.click()
			await expect(modal.getByRole('alert')).toContainText(t('已在别处变更', 'changed elsewhere'))
			await modal.getByText(t('关闭', 'Close'), { exact: true }).click()
			assert.equal((await active())[0].id, external.id)
			await stop.click()
			await button(modal, t('确认停止', 'Stop now')).click()
			await expect(summary).toContainText(t('当前没有运行中的计时器', 'No active timer'))
			assert.equal((await active()).length, 0)
			assert.equal((await owner.api(entries + '/timer/stop', {}, 'POST')).id, peerTimer.id)
			await capture('stopped')
			assert.ok(writes.length >= 6)
			assert.ok(writes.slice(1).every((write) => write.guarded))
			const scoped = page.url()
			await page.goto(origin + '/tasks/' + task.id)
			await page
				.locator('button.ba-control')
				.filter({ hasText: zh ? /^\s*工时(?:\s*·.*)?\s*$/ : /^\s*Time(?:\s*·.*)?\s*$/ })
				.click()
			await expect(page).toHaveURL(link + '?task=' + task.id)
			const taskEntries = async () => (await reader.api('/tasks/' + task.id + entries)).items
			const taskScope = modal.locator('.select').filter({ hasText: '#' + task.id })
			await button(page, create).click()
			await expect(taskScope).toBeVisible()
			await modal.getByText(t('关闭', 'Close'), { exact: true }).click()
			await expect(modal).toHaveCount(0)
			assert.equal((await taskEntries()).length, 0)
			await button(page, create).click()
			await expect(taskScope).toBeVisible()
			const end = modal.getByLabel(t('结束时间（留空计至现在）', 'End time (leave blank for now)'))
			await expect(end).toHaveValue('')
			await modal.getByLabel(remark).fill('From detail')
			const adding = { method: 'POST', ...Promise.withResolvers() }
			holdUpdate = adding
			try {
				await button(modal, save).click()
				await expect.poll(() => adding.arrived).toBe(true)
				await modal.getByLabel(remark).fill('Newer detail')
			} finally {
				adding.resolve()
			}
			await expect(table.filter({ hasText: 'From detail' })).toHaveCount(1)
			await expect(modal.getByRole('status')).toContainText(t('仍在草稿中', 'newer edits'))
			await expect(end).not.toHaveValue('')
			const [posted] = await taskEntries()
			assert.equal(posted.task_id, task.id)
			assert.ok(posted.end_time)
			await button(modal, save).click()
			await expect(table.filter({ hasText: 'Newer detail' })).toHaveCount(1)
			const finished = await taskEntries()
			assert.equal(finished.length, 1)
			assert.equal(finished[0].id, posted.id)
			assert.equal(finished[0].end_time, posted.end_time)
			assert.equal(finished[0].comment, 'Newer detail')
			assert.equal(writes.at(-1).method, 'PUT')
			assert.ok(writes.at(-1).guarded)
			console.log('PASS', width, 'task detail, cancel, blank end, delayed POST followed by one guarded PUT')
			await button(page, create).click()
			await modal.getByLabel(remark).fill('Task timer')
			await modal.getByLabel(t('持续计时', 'Run timer'), { exact: false }).check()
			await button(modal, t('开始计时', 'Start timer')).click()
			await expect(stop).toBeEnabled()
			await expect(table).toHaveCount(2)
			const [timer] = await active()
			assert.equal(timer.task_id, task.id)
			await stop.click()
			await button(modal, t('确认停止', 'Stop now')).click()
			await expect(summary).toContainText(t('当前没有运行中的计时器', 'No active timer'))
			const ended = await taskEntries()
			assert.equal(ended.length, 2)
			assert.ok(ended.find((row) => row.id === timer.id)?.end_time)
			await capture('detail')
			await button(page, create).click()
			await expect(taskScope).toBeVisible()
			await select()
			await expect(taskScope).toHaveCount(0)
			await modal.getByLabel(remark).fill('Changed to project')
			await button(modal, save).click()
			await expect(modal).toHaveCount(0)
			await expect(table).toHaveCount(2)
			const moved = (await reader.api(root + entries)).items.find(
				(row) => row.comment === 'Changed to project',
			)
			assert.equal(moved.project_id, project.id)
			assert.ok(moved.end_time && !moved.task_id)
			assert.equal((await taskEntries()).length, 2)
			console.log('PASS', width, 'scoped timer starts and stops on same row, selected project clears task')
			await page.goto(scoped)
			await expect(table.filter({ hasText: 'Changed to project' })).toHaveCount(1)
			await owner.api(root + '/users/' + reader.credentials.username, undefined, 'DELETE')
			await button(page, t('刷新工时', 'Refresh entries')).click()
			await expect(table).toHaveCount(0)
			await expect(summary.locator('.reading')).toHaveText('00:00:00')
			await expect(page.locator('.integral')).not.toContainText(project.title)
			await capture('revoked')
			console.log(
				'PASS',
				width,
				'live seconds, conditional switch, socket refresh, confirmed stop and read revocation',
			)
		} finally {
			await context.close()
		}
	}
	await visit(disabled, false)
	await visit(home, true)
}
try {
	await run(1366, 850)
	await run(320, 680)
} finally {
	await browser.close()
}
