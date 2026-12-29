import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect as playwrightExpect, request } from '@playwright/test'
import { api, base, browser, evidence, sameOrigin, users } from './arona-flow-lab.mjs'

const expect = playwrightExpect.configure({ timeout: 12_000 })
const [person, other] = users
const id = process.env.AUTOMATION_RECEIPT_PLAN
const otherId = process.env.AUTOMATION_RECEIPT_OTHER_PLAN
const mode = process.env.AUTOMATION_RECEIPT_EXPECT
const width = Number(process.env.AUTOMATION_RECEIPT_WIDTH)
assert.match(id, /^[\da-f-]{36}$/)
assert.match(otherId, /^[\da-f-]{36}$/)
assert.notEqual(id, otherId)
assert.ok(['baseline', 'fixed'].includes(mode))
assert.ok([390, 1366].includes(width))
const fixed = mode === 'fixed'
const touch = width === 390
const path = `/automations/${id}`
const endpoint = `${api}/ai${path}`
const context = await browser.newContext({
	baseURL: base,
	locale: 'en-US',
	serviceWorkers: 'block',
	reducedMotion: 'reduce',
	hasTouch: touch,
	isMobile: touch,
	viewport: { width, height: touch ? 844 : 900 },
})
const observer = await request.newContext({ baseURL: base })
const page = await context.newPage()
page.setDefaultTimeout(12_000)
const run = page.locator('[data-run]')
const rows = page.locator('[data-history]')
const receipt = page.locator('[data-receipt]')
const issues = []
const sent = []
const documentLoads = []
let dropNext = true

const restore = (name) => page.screenshot({ path: join(evidence, name + '.png') })
const activate = (locator) => (touch ? locator.tap() : locator.click())
const button = (parent, name) => parent.getByRole('button', { name, exact: true })

async function navigation() {
	if (!touch) return page
	await activate(button(page, 'Open navigation'))
	return page.getByRole('dialog', { name: 'Navigation', exact: true })
}

async function navigateTo(path) {
	const region = await navigation()
	await activate(region.locator(`a[href="${path}"]:visible`).first())
}

async function authenticPost(url, data, status) {
	const result = await observer.post(url, { data, maxRedirects: 0 })
	assert.equal(result.status(), status)
	return result.json()
}

async function signIn(user) {
	await page.locator('input[autocomplete=username]').fill(user.username)
	await page.locator('#password').fill(user.password)
	const accepted = page.waitForResponse(
		(response) => response.request().method() === 'POST' && response.url() === base + api + '/login',
	)
	await activate(button(page, 'Sign in'))
	assert.equal((await accepted).status(), 200)
}

try {
	await sameOrigin(context, issues)
	page.on('pageerror', (error) => issues.push(error.name))
	page.on('request', (req) => {
		if (req.isNavigationRequest() && req.resourceType() === 'document')
			documentLoads.push(new URL(req.url()).pathname)
	})
	const { token } = await authenticPost(
		api + '/login',
		{ username: person.username, password: person.password },
		200,
	)
	const headers = { Authorization: `Bearer ${token}` }
	async function read(path) {
		const result = await observer.get(path, { headers, maxRedirects: 0 })
		assert.equal(result.status(), 200)
		return result.json()
	}
	await page.route('**/api/v2/ai/automations/*/run', async (route) => {
		assert.equal(route.request().method(), 'POST')
		assert.equal(route.request().url(), base + endpoint + '/run')
		const { request_id } = route.request().postDataJSON()
		const result = await route.fetch({ maxRedirects: 0, maxRetries: 0 })
		assert.equal(result.status(), 201)
		const body = await result.json()
		const dropped = dropNext
		dropNext = false
		sent.push({ request_id, receipt_id: body.id, dropped, status: result.status() })
		if (dropped) await route.abort('failed')
		else await route.fulfill({ response: result })
	})

	async function finished(count) {
		await expect
			.poll(async () => {
				const data = await read(endpoint + '/runs')
				return [data.total, data.items.filter((row) => row.finished).length]
			})
			.toEqual([count, count])
		const result = await read(endpoint + '/runs')
		for (const row of result.items) {
			assert.equal(row.trigger, 'manual')
			assert.equal(row.status, 'failed')
			assert.equal(row.error_code, 'MODEL_NOT_CONFIGURED')
			assert.equal(row.notification_status, 'none')
			assert.ok(!row.conversation_id)
		}
		return result.items
	}

	await page.goto(base + path)
	await signIn(person)
	await expect(page.locator('[data-schedule]')).toBeVisible()
	await expect(run).toHaveText('Run now')
	await expect(rows).toHaveCount(0)
	await activate(run)
	await expect(run).toHaveText('Retry same run')
	await expect(
		page.getByText('No confirmation. Check the history before retrying.', { exact: true }),
	).toBeVisible()
	const [first] = await finished(1)
	assert.equal(first.id, sent[0].receipt_id)
	await restore('01-confirmation-lost')

	await navigateTo('/notes')
	await expect(page).toHaveURL(base + '/notes')
	await expect(run).toHaveCount(0)
	await page.goBack()
	await expect(page).toHaveURL(base + path)
	await expect(rows).toHaveCount(1)
	const returnLabel = fixed ? 'Retry same run' : 'Run now'
	await expect(run).toHaveText(returnLabel)
	const warning = page.getByText('No confirmation. Check the history before retrying.', { exact: true })
	const historyShortcut = button(page, 'View run history')
	if (fixed) await expect(warning).toBeVisible()
	else await expect(warning).toHaveCount(0)
	// This comparison also runs against the original frozen frontend.
	const hasHistoryShortcut = await historyShortcut.isVisible()
	if (hasHistoryShortcut) {
		await activate(historyShortcut)
		await expect(page.getByRole('heading', { name: /^Run history/ })).toBeFocused()
	}
	await activate(rows.first())
	await expect(receipt).toContainText('Choose a model connection available for automations')
	await restore('02-return-with-first-receipt')
	assert.equal(sent.length, 1, 'Navigation and original receipt read must not start another run')

	if (fixed) {
		await activate(run)
		const feedback = hasHistoryShortcut
			? 'Run failed. Check the run details.'
			: 'Run accepted. You can leave this page.'
		await expect(page.getByText(feedback, { exact: true })).toBeVisible()
		await expect(warning).toHaveCount(0)
		await expect(historyShortcut).toHaveCount(0)
		await expect(run).toHaveText('Run now')
		await expect(rows).toHaveCount(1)
		const [recovered] = await finished(1)
		assert.equal(sent.length, 2)
		assert.equal(sent[1].request_id, sent[0].request_id)
		assert.equal(sent[1].receipt_id, first.id)
		assert.equal(recovered.id, first.id)
		await restore('03-original-request-confirmed')
	}
	const newRequestIndex = sent.length
	await activate(run)
	await expect(rows).toHaveCount(2)
	const [second] = await finished(2)
	assert.equal(second.id, sent[newRequestIndex].receipt_id)
	assert.notEqual(first.id, second.id)
	assert.notEqual(sent[0].request_id, sent[newRequestIndex].request_id)
	await restore('04-second-manual-run')

	// Control: the same interrupted round trip can still be retried if the
	// original view stays mounted. Both POSTs must address the same receipt.
	await expect(run).toBeEnabled()
	const controlIndex = sent.length
	dropNext = true
	await activate(run)
	await expect(run).toHaveText('Retry same run')
	const [third] = await finished(3)
	await activate(run)
	await expect(run).toHaveText('Run now')
	await finished(3)
	assert.equal(sent.length, controlIndex + 2)
	assert.equal(sent[controlIndex].request_id, sent[controlIndex + 1].request_id)
	assert.equal(sent[controlIndex].receipt_id, third.id)
	assert.equal(sent[controlIndex + 1].receipt_id, third.id)

	// Leave a new ambiguity before a real same-document account change.
	dropNext = true
	await activate(run)
	await expect(run).toHaveText('Retry same run')
	const history = await finished(4)
	const oldRequests = sent.length
	await activate(button(page.locator('header.mast'), 'Account and display'))
	const remembered = page.waitForResponse(
		(response) =>
			response.request().method() === 'POST' &&
			response.url() === base + api + '/user/account-sessions/remember',
	)
	await activate(button(page, 'Remember and switch'))
	assert.equal((await remembered).status(), 200)
	await signIn(other)
	await navigateTo('/automations')
	await activate(
		page.locator('.directory').getByRole('button', { name: /^South receipt verification fixture/ }),
	)
	await expect(page).toHaveURL(base + '/automations/' + otherId)
	await expect(page.locator('[data-schedule]')).toBeVisible()
	await expect(run).toHaveText('Run now')
	await expect(rows).toHaveCount(0)
	assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1))
	await expect(page.getByText('North receipt verification fixture', { exact: true })).toHaveCount(0)
	const { token: otherToken } = await authenticPost(
		api + '/login',
		{ username: other.username, password: other.password },
		200,
	)
	const forbidden = await observer.get(endpoint + '/runs', {
		headers: { Authorization: `Bearer ${otherToken}` },
		maxRedirects: 0,
	})
	assert.equal(forbidden.status(), 404)
	assert.equal(sent.length, oldRequests)
	await restore('05-other-account-no-history')
	assert.deepEqual(documentLoads, [path])
	assert.deepEqual(issues, [])
	await writeFile(
		join(evidence, 'browser.json'),
		JSON.stringify(
			{
				first_request: sent[0].request_id,
				run_ids: history.map((row) => row.id),
				network_statuses: sent.map((row) => row.status),
				discarded_responses: sent.filter((row) => row.dropped).length,
				button_before_leaving: 'Retry same run',
				button_after_return: returnLabel,
				warning_visible_after_return: fixed,
				original_visible_after_return: true,
				cross_page_recovery_reused_request: fixed,
				explicit_run_now_created_new_run: second.id !== first.id,
				same_page_retry_reused_request: sent[controlIndex].request_id === sent[controlIndex + 1].request_id,
				other_account_has_own_empty_history: true,
				other_account_cannot_read_first_history: true,
				document_navigations: documentLoads.length,
			},
			null,
			2,
		) + '\n',
	)
	console.log(
		`Returned to the original receipt with ${returnLabel}; the same-view retry and account isolation checks passed`,
	)
} catch (error) {
	if (await page.locator('[data-schedule]').isVisible()) await restore('failure')
	throw error
} finally {
	await observer.dispose()
	await context.close()
	await browser.close()
}
