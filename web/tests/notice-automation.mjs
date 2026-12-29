import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { api, call, engine, expect, flow, protect, response, users } from './sharing-flow-lab.mjs'

const plans = '/ai/automations'
const feed = '/notifications'
const snapshotPath = '/client/notifications/snapshot'
const zh = engine === 'webkit'
const label = (english, chinese) => (zh ? chinese : english)
const reminder = 'Check the synthetic dispatch before the next shift'

await flow('notification to automation plan and receipt', async (context) => {
	const owner = await context(zh ? 390 : 320, users[0], zh ? 'zh-CN' : 'en')
	const other = await context(1440, users[1])
	const { page } = owner
	const request = (actor, path, options = {}) =>
		call(actor.client, path, { ...options, headers: actor.headers })
	const post = (path, data) => request(owner, path, { method: 'POST', status: 201, data })
	const bell = page.locator('.bell')
	const noticeLabel = label('Notifications', '通知')
	const badge = (count) =>
		count ? label(`Notifications, ${count} unread`, `通知，${count} 条未读`) : noticeLabel
	await page.goto('/')
	await expect(bell).toHaveAttribute('aria-label', badge(0))
	assert.equal((await request(owner, feed)).total, 0)

	const first = await post(plans, {
		title: 'Morning dispatch',
		prompt: reminder,
		kind: 'reminder',
		enabled: true,
		timezone: 'Asia/Shanghai',
		schedule: { kind: 'once', at: new Date(Date.now() + 6000).toISOString() },
		notify_on_success: false,
		notify_on_failure: false,
	})
	const { title, id } = first
	const plan = `${plans}/${id}`
	const url = `/automations/${id}`
	const second = await post(plans, {
		title: 'Evening dispatch',
		prompt: 'Different notice text for a different schedule',
		kind: 'reminder',
		enabled: false,
		timezone: 'Asia/Shanghai',
		schedule: { kind: 'daily', time: '18:30' },
		notify_on_success: false,
		notify_on_failure: false,
	})
	const device = await post('/user/client/notifications/token', {
		installation_id: randomUUID(),
		device_name: 'Synthetic automation notice reader',
	})
	const deviceHeaders = { Authorization: 'Bearer ' + protect(device.token) }
	const snapshot = () => call(owner.client, snapshotPath, { headers: deviceHeaders })
	const notices = async () => (await request(owner, feed)).items ?? []
	const panel = page.getByRole('dialog', { name: noticeLabel, exact: true })
	const record = (heading) => panel.locator('article').filter({ hasText: heading })
	const layout = async () => {
		assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1))
	}
	const run = async (target) => {
		const receipt = await post(`${plans}/${target.id}/run`, { request_id: randomUUID() })
		await expect
			.poll(async () => {
				const saved = await request(owner, `${plans}/${target.id}/runs/${receipt.id}`)
				return saved.finished && saved.notification_status
			})
			.toBe('sent')
		return receipt
	}

	const scheduledRuns = async () => (await request(owner, `${plan}/runs`)).items ?? []
	await expect
		.poll(async () => (await scheduledRuns())[0]?.notification_status, { timeout: 24000 })
		.toBe('sent')
	const [completed] = await scheduledRuns()
	assert.equal(completed.trigger, 'schedule')
	await run(second)
	await expect(bell).toHaveAttribute('aria-label', badge(2))
	assert.equal((await snapshot()).counts.unread_notifications, 2)
	assert.equal((await request(other, feed)).total, 0)
	await request(other, plan, { status: 404 })
	const rows = await notices()
	const selected = rows.find((row) => row.notification.automation_id === id)
	const remaining = rows.find((row) => row.notification.automation_id === second.id)
	assert.ok(selected && remaining)
	assert.equal(selected.name, 'ai.automation')
	assert.equal(selected.notification.run_id, undefined)
	assert.equal(selected.notification.message, reminder)
	await bell.click()
	await expect(record(title).getByText(reminder)).toBeVisible()
	await expect(record(second.title)).toHaveCount(1)
	await layout()
	await owner.screenshot('automation-reminders')

	const markPath = api + feed + '/' + selected.id
	let writes = 0
	await page.route(`**${markPath}`, async (route) => {
		if (route.request().method() !== 'PUT') return route.fallback()
		writes++
		assert.deepEqual(route.request().postDataJSON(), { read: true })
		// Persist the real mutation, then drop its response to the browser.
		const committed = await route.fetch({ maxRedirects: 0 })
		assert.equal(committed.status(), 200)
		await route.abort('failed')
	})
	await record(title).locator('.detail').click()
	await expect(page).toHaveURL(url)
	await expect(page.locator('[data-schedule]').getByRole('heading', { name: title })).toBeVisible()
	await expect(bell).toHaveAttribute('aria-label', badge(1))
	assert.equal(writes, 1)
	assert.deepEqual(
		(await snapshot()).notifications.map((notice) => notice.id),
		[remaining.id],
	)
	await layout()

	const receiptPath = `${plan}/runs/${completed.id}`
	const broken = (route) => route.abort('failed')
	await page.route(`**${api}${receiptPath}`, broken, { times: 1 })
	await page.locator('[data-history]').click()
	const receipt = page.locator('[data-receipt]')
	await expect(receipt.getByRole('alert')).toBeVisible()
	const retry = receipt.getByRole('button', { name: label('Retry', '重试'), exact: true })
	await expect(retry).toBeVisible({ timeout: 3500 })
	const [retried] = await Promise.all([response(page, 'GET', api + receiptPath), retry.click()])
	assert.equal(retried.status(), 200)
	await expect(receipt).toContainText(label('Saved to notifications', '已存入站内通知'))
	await expect(receipt).toContainText(completed.id)
	await owner.screenshot('automation-receipt')

	await request(owner, `${plans}/${second.id}`, {
		method: 'DELETE',
		status: 204,
		data: { expected_revision: second.revision },
	})
	await bell.click()
	const expired = response(page, 'GET', api + plans + '/' + second.id)
	await record(second.title).locator('.detail').click()
	assert.equal((await expired).status(), 404)
	await expect(page.getByRole('alert')).toHaveText(
		/Schedule missing or no longer accessible|找不到此计划，或你已无权查看/,
	)
	await expect(page.locator('[data-schedule]')).toHaveCount(0)
	await expect(page.locator('[data-receipt]')).toHaveCount(0)
	await expect(bell).toHaveAttribute('aria-label', badge(0))
	await page.getByRole('button', { name: label('Schedules', '所有计划'), exact: true }).click()
	await expect(page).toHaveURL('/automations')
	await expect(page.getByRole('button', { name: new RegExp(title) })).toBeVisible()
	await expect(page.getByRole('button', { name: new RegExp(second.title) })).toHaveCount(0)
	await layout()
	assert.equal((await snapshot()).counts.unread_notifications, 0)
	console.log(
		'PASS real reminder receipts, exact plan, server-confirmed unread, weak transport and deleted target',
	)
})
