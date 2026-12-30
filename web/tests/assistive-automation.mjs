import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect as playwrightExpect } from '@playwright/test'

const timeout = 30_000
const expect = playwrightExpect.configure({ timeout })
const uuid = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i

function command(request) {
	const body = request.postDataJSON()
	assert.ok(typeof body?.request_id === 'string' && uuid.test(body.request_id), 'invalid manual request ID')
	assert.ok(Number.isInteger(body.plan_revision) && body.plan_revision > 0, 'invalid manual plan revision')
	return { request_id: body.request_id, plan_revision: body.plan_revision }
}

async function inView(locator) {
	await expect(locator).toBeVisible()
	await locator.scrollIntoViewIfNeeded({ timeout })
	await expect(locator).toBeInViewport()
}

// The signed-in zh-CN fixture starts on /automations. Its sole agent plan is
// paused, has no runs or available automation model, and sends no notifications.
// The caller owns the browser, network profile, evidence directory and teardown.
export async function exerciseRun({ page, origin, planId, touch, evidence }) {
	assert.ok(
		typeof origin === 'string' && /^http:\/\/127\.0\.0\.1:\d+$/.test(origin),
		'expected a loopback origin',
	)
	assert.ok(typeof planId === 'string' && uuid.test(planId), 'invalid automation fixture ID')
	const directoryUrl = `${origin}/automations`
	const planUrl = `${directoryUrl}/${planId}`
	const postUrl = `${origin}/api/v2/ai/automations/${planId}/run`
	const activate = (loc) => (touch ? loc.tap({ timeout }) : loc.click({ timeout }))
	const plan = page.locator('.directory').getByRole('button')
	const schedule = page.locator('[data-schedule]')
	const scheduleRevision = schedule.locator('.intro .digits')
	const run = page.locator('[data-run]')
	const rows = page.locator('[data-history]')
	const historyTitle = page.getByRole('heading', { name: /^执行历史/ })
	const historyTotal = historyTitle.locator('small')
	const historyShortcut = page.getByRole('button', { name: '查看执行历史', exact: true })
	const receipt = page.locator('[data-receipt]')
	const warning = page.getByText('没有收到服务器确认。请查看记录再重试。', { exact: true })
	const failed = page.getByText('执行失败。请查看执行记录。', { exact: true })
	const running = page.getByText('执行中。可离开此页，执行会继续。', { exact: true })
	const attempts = []
	let intercepted = false
	let firstStatus
	let firstReceipt

	const track = (request) => {
		if (request.url() === postUrl && request.method() === 'POST') attempts.push(request)
	}
	const loseFirstReply = async (route) => {
		if (route.request().method() !== 'POST' || intercepted) return route.fallback()
		intercepted = true
		let response
		try {
			response = await route.fetch({ timeout, maxRedirects: 0, maxRetries: 0 })
			const status = response.status()
			if (status === 201) firstReceipt = await response.json()
			firstStatus = status
		} catch {
			firstStatus = 'no readable upstream response'
			return route.abort('failed')
		}
		if (firstStatus === 201) await route.abort('failed')
		else await route.fulfill({ response })
	}
	const expectHistory = async (count) => {
		// The count is rendered only after the history query supplies data.
		await expect(historyTotal).toHaveText(`${count} / 50`)
		await expect(rows).toHaveCount(count)
	}
	const navigate = async (path) => {
		const mobileMenu = page.getByRole('button', { name: '打开导航', exact: true })
		let region = page.locator('#rail')
		if (await mobileMenu.isVisible()) {
			await activate(mobileMenu)
			region = page.getByRole('dialog', { name: '导航', exact: true })
		}
		await activate(region.locator(`a[href="${path}"]`))
		await expect(page).toHaveURL(origin + path)
	}
	const readReceipt = async (id, revision) => {
		await expectHistory(1)
		await expect(rows).toHaveAttribute('aria-expanded', 'true')
		await expect(rows).toContainText('失败')
		await expect(rows).toContainText('手动')
		await expect(receipt.getByText(`REV ${revision}`, { exact: true })).toBeVisible()
		await expect(receipt.getByText('请选择可用于自动化的模型连接。', { exact: true })).toBeVisible()
		await expect(receipt).toContainText('未通知')
		await inView(receipt.getByText(id, { exact: true }))
	}

	await expect(page).toHaveURL(directoryUrl)
	await expect(plan).toHaveCount(1)
	const documentStart = await page.evaluate(() => performance.timeOrigin)
	await page.route(postUrl, loseFirstReply)
	page.on('request', track)
	try {
		await activate(plan)
		await expect(page).toHaveURL(planUrl)
		// The folded list is intentionally outside the mobile accessibility tree.
		await expect(page.locator('.directory button.record')).toHaveAttribute('aria-current', 'page')
		await expect(scheduleRevision).toHaveText(/^ARONA\s*\/\s*REV \d+$/)
		await expect(schedule.getByText('定时执行已暂停', { exact: true })).toBeVisible()
		await expect(schedule.locator('details .hint')).toContainText(/成功通知\s*关\s*·\s*失败通知\s*关/)
		await expectHistory(0)
		await expect(run).toHaveText('立即运行')
		await activate(run)
		await expect
			.poll(() => firstStatus, { message: 'first manual run reached the isolated service' })
			.not.toBeUndefined()
		assert.equal(firstStatus, 201, 'real upstream response to the first manual run')
		await expect(run).toHaveText('重试同一次运行')
		await inView(warning)
		assert.equal(attempts.length, 1, 'one initial activation sends one request')
		const original = command(attempts[0])
		const revision = original.plan_revision
		await expect(scheduleRevision).toHaveText(new RegExp(`^ARONA\\s*/\\s*REV ${revision}$`))
		const id = firstReceipt?.id
		assert.ok(typeof id === 'string' && uuid.test(id), 'invalid first run receipt ID')
		assert.equal(firstReceipt.automation_revision, revision)

		await navigate('/notes')
		await expect(run).toHaveCount(0)
		assert.equal(await page.evaluate(() => performance.timeOrigin), documentStart)
		await page.goBack({ timeout })
		await expect(page).toHaveURL(planUrl)
		assert.equal(await page.evaluate(() => performance.timeOrigin), documentStart)
		await expect(run).toHaveText('重试同一次运行')
		await inView(warning)
		await inView(historyShortcut)
		await page.screenshot({ path: join(evidence, 'automation-unconfirmed.png'), timeout })
		await activate(historyShortcut)
		await expect(historyTitle).toBeFocused()
		await expect(historyTitle).toBeInViewport()
		await expectHistory(1)
		await expect(rows).toHaveAttribute('aria-expanded', 'false')
		await inView(rows)
		await activate(rows)
		await readReceipt(id, revision)
		assert.equal(attempts.length, 1, 'leaving, returning and reading a receipt send no manual request')

		const [replay] = await Promise.all([
			page.waitForResponse(
				(response) => response.url() === postUrl && response.request().method() === 'POST',
				{ timeout },
			),
			activate(run),
		])
		assert.equal(replay.status(), 201)
		const confirmed = await replay.json()
		assert.equal(confirmed.id, id)
		assert.equal(confirmed.automation_revision, revision)
		assert.equal(confirmed.trigger, 'manual')
		assert.equal(confirmed.status, 'failed')
		assert.equal(confirmed.error_code, 'MODEL_NOT_CONFIGURED')
		assert.equal(confirmed.notification_status, 'none')
		assert.ok(!confirmed.conversation_id)
		await inView(failed)
		await expect(warning).toHaveCount(0)
		await expect(historyShortcut).toHaveCount(0)
		await expect(running).toHaveCount(0)
		await expect(run).toHaveText('立即运行')
		await readReceipt(id, revision)
		await page.screenshot({ path: join(evidence, 'automation-confirmed.png'), timeout })

		// Leaving the detail clears its history query. Reopen it to check the
		// persisted count and receipt after the run refresh has had time to settle.
		const containers = page.locator('.dispatch, .dispatch .log')
		await expect(containers).toHaveCount(2)
		const offsets = () => containers.evaluateAll((items) => items.map((item) => item.scrollTop))
		await containers.evaluateAll((items) => {
			for (const item of items) item.scrollTop = item.scrollHeight
		})
		if (touch)
			assert.ok(
				(await offsets()).some((n) => n > 0),
				'Expected a scrollable touch receipt',
			)
		await navigate('/automations')
		await expect(historyTotal).toHaveCount(0)
		await expect.poll(offsets).toEqual([0, 0])
		await activate(plan)
		await expect(page).toHaveURL(planUrl)
		await expectHistory(1)
		await expect.poll(offsets).toEqual([0, 0])
		await expect(rows).toHaveAttribute('aria-expanded', 'false')
		await activate(rows)
		await readReceipt(id, revision)
		await navigate('/automations')
		await expect(plan).toHaveCount(1)
		assert.equal(await page.evaluate(() => performance.timeOrigin), documentStart)
		assert.equal(attempts.length, 2, 'one retry activation sends one request')
		assert.deepEqual(command(attempts[1]), original)
		const result = { requestId: original.request_id, runId: id, revision }
		await writeFile(join(evidence, 'automation-receipt.json'), JSON.stringify(result, null, 2) + '\n')
		return result
	} finally {
		page.off('request', track)
		await page.unroute(postUrl, loseFirstReply)
	}
}
