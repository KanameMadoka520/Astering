import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect as playwrightExpect, request } from '@playwright/test'
import { api, base, browser, evidence, sameOrigin, users } from './arona-flow-lab.mjs'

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
assert.ok([390, 1366].includes(width))
const touch = width === 390
const context = await browser.newContext({
	baseURL: base,
	locale: 'en-US',
	reducedMotion: 'reduce',
	serviceWorkers: 'block',
	hasTouch: touch,
	isMobile: touch,
	viewport: { width, height: touch ? 844 : 900 },
})
const observer = await request.newContext({ baseURL: base })
const page = await context.newPage()
page.setDefaultTimeout(12_000)
const issues = []
const documentLoads = []
const records = {}
const run = page.locator('[data-run]')
const rows = page.locator('[data-history]')
const warning = page.getByText('No confirmation. Check the history before retrying.', { exact: true })
const accepted = page.getByText('Run accepted. You can leave this page.', { exact: true })
const conflict = page.getByText('Schedule changed elsewhere. Check the latest version first.', {
	exact: true,
})
const activate = (loc) => (touch ? loc.tap() : loc.click())
const button = (parent, name) => parent.getByRole('button', { name, exact: true })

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
		await expect(warning).toBeVisible()
		assert.equal(launch.length, 1)
		await activate(run)
		if (rejected) {
			await expect(conflict).toBeVisible()
			await expect(accepted).toHaveCount(0)
		} else {
			await expect(accepted).toBeVisible()
			await expect(rows).toHaveCount(1)
		}
		await expect(run).toHaveText('Run now')
		await expect(warning).toHaveCount(0)
		assert.equal(launch.length, 2)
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
		}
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
