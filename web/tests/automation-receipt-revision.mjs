import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect as playwrightExpect, request } from '@playwright/test'
import { api, base, browser, engine, evidence, sameOrigin, users } from './arona-flow-lab.mjs'

const expect = playwrightExpect.configure({ timeout: 12_000 })
const paths = JSON.parse(process.env.AUTOMATION_RECEIPT_PLANS)
const situations = [
	['unchanged', 'Unchanged draft plan'],
	['changed', 'Editable draft plan'],
	['committed', 'Committed receipt plan'],
]
assert.deepEqual(
	Object.keys(paths),
	situations.map(([name]) => name),
)
assert.equal(new Set(Object.values(paths)).size, situations.length)
const [owner, other] = users
const otherId = process.env.AUTOMATION_RECEIPT_OTHER_PLAN
const width = Number(process.env.AUTOMATION_RECEIPT_WIDTH)
assert.ok([320, 390, 1366].includes(width))
const touch = width <= 390
const context = await browser.newContext({
	baseURL: base,
	locale: 'en-US',
	reducedMotion: 'reduce',
	serviceWorkers: 'block',
	hasTouch: touch,
	isMobile: touch && engine !== 'firefox',
	viewport: { width, height: width === 320 ? 640 : touch ? 844 : 900 },
})
const observer = await request.newContext({ baseURL: base })
const page = await context.newPage()
page.setDefaultTimeout(12_000)
const issues = []
const documentLoads = []
const records = {}
const run = page.locator('[data-run]')
const rows = page.locator('[data-history]')
const receipt = page.locator('[data-receipt]')
const history = page.getByRole('heading', { name: /^Run history/ })
const warning = page.getByText('No confirmation. Check the history before retrying.', { exact: true })
const failed = page.getByText('Run failed. Check the run details.', { exact: true })
const running = page.getByText('Run in progress. You can leave this page.', { exact: true })
const conflict = page.getByText('Schedule changed elsewhere. Check the latest version first.', {
	exact: true,
})
const activate = (loc) => (touch ? loc.tap() : loc.click())
const button = (parent, name) => parent.getByRole('button', { name, exact: true })

async function inView(locator) {
	await expect(locator).toBeVisible()
	await locator.scrollIntoViewIfNeeded()
	await expect(locator).toBeInViewport({ ratio: 0.9 })
}

async function noHorizontalOverflow(stage) {
	const { layoutWidth, overflow } = await page.evaluate(() => {
		const nodes = [
			document.documentElement,
			...document.querySelectorAll('.dispatch, .dispatch .station, .dispatch .log, [data-receipt]'),
		]
		const overflow = nodes
			.filter((node) => node.clientWidth > 0 && node.scrollWidth - node.clientWidth > 1)
			.map((node) => [node.className || node.tagName, node.scrollWidth - node.clientWidth])
		return { layoutWidth: document.documentElement.clientWidth, overflow }
	})
	assert.ok(layoutWidth <= width + 1, `${stage}: ${layoutWidth}px layout in a ${width}px viewport`)
	assert.deepEqual(overflow, [], `${stage}: horizontal overflow in CSS pixels`)
}

async function readReceipt(id, revision) {
	await expect(rows).toHaveCount(1)
	await expect(rows).toHaveAttribute('aria-expanded', 'true')
	await inView(receipt.getByText(id, { exact: true }))
	await inView(receipt.getByText(`REV ${revision}`, { exact: true }))
}

async function navigation() {
	if (!touch) return page
	await activate(button(page, 'Open navigation'))
	return page.getByRole('dialog', { name: 'Navigation', exact: true })
}

async function navigate(path) {
	const region = await navigation()
	await activate(region.locator(`a[href="${path}"]:visible`).first())
	await expect(page).toHaveURL(base + path)
}

async function signIn(user) {
	await page.locator('input[autocomplete=username]').fill(user.username)
	await page.locator('#password').fill(user.password)
	const response = page.waitForResponse(
		(response) => response.request().method() === 'POST' && response.url() === base + api + '/login',
	)
	await activate(button(page, 'Sign in'))
	assert.equal((await response).status(), 200)
}

async function tokenFor(user) {
	const response = await observer.post(api + '/login', {
		data: { username: user.username, password: user.password },
		maxRedirects: 0,
	})
	assert.equal(response.status(), 200)
	return { Authorization: `Bearer ${(await response.json()).token}` }
}

async function call(path, headers, method = 'GET', data, status = 200) {
	const response = await observer.fetch(path, { headers, method, data, maxRedirects: 0 })
	assert.equal(response.status(), status)
	return response.json()
}

async function saveRevision(path, headers, current, title, status = 200) {
	const fields = [
		'kind',
		'timezone',
		'enabled',
		'schedule',
		'options',
		'max_runtime_seconds',
		'notify_on_success',
		'notify_on_failure',
	]
	const payload = Object.fromEntries(fields.map((field) => [field, current[field]]))
	return call(
		path,
		headers,
		'PUT',
		{
			...payload,
			title,
			prompt: 'Revised synthetic text with no actions.',
			expected_revision: current.revision,
		},
		status,
	)
}

async function expectRuns(path, headers, count) {
	await expect
		.poll(async () => {
			const history = await call(path + '/runs', headers)
			return [history.total, history.items.filter((item) => item.finished).length]
		})
		.toEqual([count, count])
	const { items } = await call(path + '/runs', headers)
	for (const item of items) {
		assert.equal(item.trigger, 'manual')
		assert.equal(item.error_code, 'MODEL_NOT_CONFIGURED')
		assert.equal(item.notification_status, 'none')
		assert.ok(!item.conversation_id)
	}
	return items
}

function capture(name) {
	return page.screenshot({ path: join(evidence, name + '.png') })
}

try {
	await sameOrigin(context, issues)
	page.on('pageerror', (error) => issues.push(error.name))
	page.on('request', (req) => {
		if (req.isNavigationRequest() && req.resourceType() === 'document')
			documentLoads.push(new URL(req.url()).pathname)
	})
	const attempts = new Map(Object.values(paths).map((path) => [api + path + '/run', []]))
	await page.route('**/api/v2/ai/automations/*/run', async (route) => {
		const req = route.request()
		const url = new URL(req.url())
		const records = attempts.get(url.pathname)
		assert.ok(url.origin === base && records)
		assert.equal(req.method(), 'POST')
		const body = req.postDataJSON()
		assert.match(body.request_id, /^[\da-f-]{36}$/)
		assert.ok(Number.isInteger(body.plan_revision))
		if (!records.length && url.pathname !== api + paths.committed + '/run') {
			// No call to fetch: the original POST is stopped before Rust.
			records.push({ request: body, status: null, delivery: 'blocked-before-server' })
			await route.abort('failed')
			return
		}
		const response = await route.fetch({ maxRedirects: 0, maxRetries: 0 })
		const reply = await response.json()
		const dropped = !records.length
		records.push({
			request: body,
			status: response.status(),
			receipt: reply.id,
			detail: reply.detail,
			automation_revision: reply.automation_revision,
			delivery: dropped ? 'response-dropped' : 'visible',
		})
		if (dropped) await route.abort('failed')
		else await route.fulfill({ response })
	})
	const [ownerHeaders, otherHeaders] = await Promise.all([tokenFor(owner), tokenFor(other)])
	await page.goto(base + '/automations')
	await signIn(owner)

	for (const [name, title] of situations) {
		if (new URL(page.url()).pathname !== '/automations') await navigate('/automations')
		const path = api + paths[name]
		const id = paths[name].split('/').at(-1)
		const view = '/automations/' + id
		const launch = attempts.get(path + '/run')
		const initial = await call(path, ownerHeaders)
		assert.equal(initial.enabled, false)
		await activate(page.locator('.directory').getByRole('button', { name: new RegExp('^' + title) }))
		await expect(page).toHaveURL(base + view)
		await expect(run).toHaveText('Run now')
		await activate(run)
		await expect(run).toHaveText('Retry same run')
		await expect(warning).toBeVisible()
		assert.equal(launch.length, 1)
		const [first] = launch
		assert.equal(first.request.plan_revision, initial.revision)
		const committed = name === 'committed'
		const rejected = name === 'changed'
		assert.equal(first.delivery, committed ? 'response-dropped' : 'blocked-before-server')
		assert.equal(first.status, committed ? 201 : null)
		const original = await expectRuns(path, ownerHeaders, committed ? 1 : 0)
		if (committed) assert.equal(original[0].id, first.receipt)

		await navigate('/notes')
		await expect(run).toHaveCount(0)
		const revisedTitle = title + ' revised'
		let plan = initial
		if (name !== 'unchanged') {
			await saveRevision(path, otherHeaders, initial, revisedTitle, 404)
			plan = await saveRevision(path, ownerHeaders, initial, revisedTitle)
			assert.ok(plan.revision > initial.revision)
			assert.equal(plan.title, revisedTitle)
		}
		await page.goBack()
		await expect(page).toHaveURL(base + view)
		await expect(
			page.locator('[data-schedule]').getByRole('heading', { name: plan.title, exact: true }),
		).toBeVisible()
		await expect(run).toHaveText('Retry same run')
		await inView(warning)
		const historyShortcut = button(page, 'View run history')
		await inView(historyShortcut)
		await noHorizontalOverflow(`${name}: pending confirmation after back`)
		await activate(historyShortcut)
		await expect(history).toBeFocused()
		await inView(history)
		if (committed) {
			await expect(rows).toHaveCount(1)
			await expect(rows).toHaveAttribute('aria-expanded', 'false')
			await page.keyboard.press('Tab')
			await expect(rows).toBeFocused()
			await page.getByRole('button', { name: 'Delete schedule', exact: true }).focus()
			await page.keyboard.press('Tab')
			await expect(rows).toBeFocused()
			await inView(rows)
			await page.keyboard.press('Enter')
			await expect(rows).toBeFocused()
			await readReceipt(first.receipt, initial.revision)
			await noHorizontalOverflow(`${name}: original receipt before retry`)
			await expect(warning).toBeVisible()
		} else {
			await inView(page.getByText('No runs yet. The last 50 summaries are kept here.', { exact: true }))
			await expect(rows).toHaveCount(0)
		}
		await page.locator('[data-edit]').focus()
		await page.keyboard.press('Shift+Tab')
		await expect(run).toBeFocused()
		await inView(run)
		assert.equal(launch.length, 1, 'Returning, moving focus and reading history do not submit a run')
		await capture(`${name}-before-retry`)
		await activate(run)
		if (rejected) {
			await inView(conflict)
			await expect(failed).toHaveCount(0)
			await expect(rows).toHaveCount(0)
			await expect(receipt).toHaveCount(0)
		} else {
			await inView(failed)
			await expect(rows).toHaveCount(1)
		}
		await expect(run).toHaveText('Run now')
		await expect(warning).toHaveCount(0)
		await expect(historyShortcut).toHaveCount(0)
		await expect(running).toHaveCount(0)
		assert.equal(launch.length, 2, 'One activation sends one retry')
		const retry = launch[1]
		assert.deepEqual(retry.request, first.request)
		assert.equal(retry.status, rejected ? 409 : 201)
		if (rejected) assert.equal(retry.detail, 'automation_changed')
		else assert.equal(retry.automation_revision, initial.revision)
		if (committed) assert.equal(retry.receipt, first.receipt)
		const after = await expectRuns(path, ownerHeaders, rejected ? 0 : 1)
		if (after.length) {
			assert.equal(after[0].id, retry.receipt)
			assert.equal(after[0].automation_revision, initial.revision)
			await readReceipt(retry.receipt, initial.revision)
		}
		await noHorizontalOverflow(`${name}: after retry`)
		assert.equal(launch.length, 2, 'Reading the confirmed receipt does not submit a run')
		assert.equal((await call(path, ownerHeaders)).revision, plan.revision)
		assert.equal((await call(path, ownerHeaders)).title, plan.title)
		await call(path + '/run', otherHeaders, 'POST', first.request, 404)
		await call(path + '/runs', otherHeaders, 'GET', undefined, 404)
		records[name] = {
			attempt: first.delivery,
			attempt_status: first.status,
			retry_status: retry.status,
			retry_detail: retry.detail ?? null,
			request: first.request,
			receipt_id: retry.receipt ?? null,
			final_revision: plan.revision,
			accepted_rows: after.length,
		}
		await capture(name)
		console.log(
			`${name}: ${first.delivery}, retry HTTP ${retry.status}, ${after.length} persisted manual runs`,
		)
	}

	await activate(button(page.locator('header.mast'), 'Account and display'))
	const remember = page.waitForResponse(
		(response) =>
			response.request().method() === 'POST' &&
			response.url() === base + api + '/user/account-sessions/remember',
	)
	await activate(button(page, 'Remember and switch'))
	assert.equal((await remember).status(), 200)
	await signIn(other)
	await navigate('/automations')
	await activate(
		page.locator('.directory').getByRole('button', { name: /^South receipt verification fixture/ }),
	)
	await expect(page).toHaveURL(base + '/automations/' + otherId)
	await expect(run).toHaveText('Run now')
	await expect(rows).toHaveCount(0)
	await expect(warning).toHaveCount(0)
	await expect(conflict).toHaveCount(0)
	await expect(page.locator('.directory')).not.toContainText('Committed receipt plan')
	await noHorizontalOverflow('other account')
	assert.deepEqual(documentLoads, ['/automations'])
	assert.deepEqual(issues, [])
	await capture('other-account')
	await writeFile(
		join(evidence, 'browser.json'),
		JSON.stringify(
			{ cases: records, other_account_isolated: true, document_navigations: documentLoads.length },
			null,
			2,
		) + '\n',
	)
} catch (error) {
	if (await page.locator('[data-schedule]').isVisible()) await capture('failure')
	throw error
} finally {
	await observer.dispose()
	await context.close()
	await browser.close()
}
