import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect as playwrightExpect, request } from '@playwright/test'
import { api, base, browser, evidence, login, sameOrigin, users } from './arona-flow-lab.mjs'

const expect = playwrightExpect.configure({ timeout: 9500 })
const mode = process.env.AUTOMATION_CREATION_MODE
const width = Number(process.env.AUTOMATION_CREATION_WIDTH)
const [owner, other] = users
const context = await browser.newContext({
	baseURL: base,
	locale: 'en-US',
	timezoneId: 'UTC',
	serviceWorkers: 'block',
	reducedMotion: 'reduce',
	hasTouch: width < 600,
	isMobile: width < 600,
	viewport: { width, height: width < 600 ? 844 : 900 },
})
const observer = await request.newContext({ baseURL: base })
const page = await context.newPage()
const oracle = { request: observer }
page.setDefaultTimeout(9500)
const issues = []
const results = []
await sameOrigin(context, issues)
page.on('pageerror', (error) => issues.push(error.name))
const headers = await login(oracle, owner)
const otherHeaders = await login(oracle, other)
await login(context, owner)
const standardPath = api + '/ai/automations'
const receiptPath = standardPath + '/with-receipt'
const endpoint = (url) => url.pathname === standardPath
const creationEndpoint = (url) => endpoint(url) || url.pathname === receiptPath
const title = (suffix) => 'Future observation ' + suffix
const reminder = 'Review the synthetic lighthouse log.'
const button = (parent, name) => parent.getByRole('button', { name, exact: true })
const dialog = () => page.getByRole('dialog', { name: 'New schedule', exact: true })
const save = () => dialog().locator('[data-save]')
const snap = (name) => page.screenshot({ path: join(evidence, name + '.png'), animations: 'disabled' })
const check = () => button(dialog(), 'Check schedules')
const status = () => dialog().locator('.creation-check [role=status]')
const retryText = 'Retry same schedule'
const unavailable = 'A safe retry is unavailable. Check the schedules first.'
const noConfirmation = 'No save confirmation. You can retry the same schedule. Your draft is still here.'
const UUIDv4 = /^[a-f\d]{8}-[a-f\d]{4}-4[a-f\d]{3}-[89ab][a-f\d]{3}-[a-f\d]{12}$/i

async function get(path, status = 200, authorization = headers) {
	const reply = await observer.get(api + path, { headers: authorization, maxRedirects: 0 })
	assert.equal(reply.status(), status)
	return reply.json()
}

async function start(suffix) {
	await page.goto('/automations')
	await button(page, 'New schedule').click()
	await expect(dialog()).toBeVisible()
	await dialog().locator('[data-title]').fill(title(suffix))
	await dialog().locator('[data-prompt]').fill(reminder + ' ' + suffix)
	await dialog().locator('[data-kind]').selectOption('once')
	const future = new Date(Date.now() + 2 * 86400000).toISOString().slice(0, 16)
	await dialog().locator('[data-zone]').fill('UTC')
	await dialog().locator('[data-once]').fill(future)
	await expect(dialog().locator('[data-enabled]')).toBeChecked()
	await expect(save()).toBeEnabled()
}

async function mutate(method, path, status, data, requestKey) {
	const reply = await observer.fetch(api + path, {
		method,
		headers: { ...headers, ...(requestKey && { 'Idempotency-Key': requestKey }) },
		data,
		maxRedirects: 0,
	})
	assert.equal(reply.status(), status)
	return reply.status() === 204 ? undefined : reply.json()
}

async function matching(suffix) {
	const result = await get('/ai/automations?per_page=20')
	return result.items.filter((plan) => plan.title === title(suffix))
}

async function navigate(path) {
	let region = page
	if (width < 600) {
		await button(page, 'Open navigation').click()
		region = page.getByRole('dialog', { name: 'Navigation', exact: true })
	}
	await region.locator('a[href="' + path + '"]:visible').first().click()
	await expect(page).toHaveURL(base + path)
}

async function review() {
	const [reply] = await Promise.all([
		page.waitForResponse((response) => {
			const url = new URL(response.url())
			return endpoint(url) && url.searchParams.has('q') && response.request().method() === 'GET'
		}),
		check().click(),
	])
	return reply.status()
}

async function discard() {
	const closer = button(dialog(), 'Close and discard draft')
	await expect(closer).toBeEnabled()
	page.once('dialog', (confirmation) => confirmation.accept())
	await closer.click()
	await expect(dialog()).toHaveCount(0)
}

async function intercept(handle) {
	const writes = []
	const handler = async (route) => {
		if (route.request().method() !== 'POST') return route.fallback()
		const entry = {
			path: new URL(route.request().url()).pathname,
			body: route.request().postData(),
			key: route.request().headers()['idempotency-key'],
		}
		writes.push(entry)
		const forward = async (options) => {
			const reply = await route.fetch({ maxRedirects: 0, maxRetries: 0, ...options })
			entry.status = reply.status()
			if (reply.status() === 201) {
				const created = await reply.json()
				assert.equal(created.enabled, true)
				assert.ok(Date.parse(created.next_run) > Date.now())
				entry.id = created.id
			}
			return reply
		}
		await handle(route, entry, writes.length, forward)
	}
	await page.route(creationEndpoint, handler)
	return { writes, stop: () => page.unroute(creationEndpoint, handler) }
}

function verifiedReplay(writes) {
	assert.equal(writes.length, 2)
	assert.deepEqual(writes.map((entry) => entry.path), [receiptPath, receiptPath])
	assert.match(writes[0].key, UUIDv4)
	assert.equal(writes[0].key, writes[1].key)
	assert.equal(writes[0].body, writes[1].body)
}

async function baseline() {
	await start('baseline')
	const committed = []
	const keys = []
	await page.route(endpoint, async (route) => {
		if (route.request().method() !== 'POST') return route.fallback()
		keys.push(route.request().headers()['idempotency-key'] ?? null)
		const reply = await route.fetch({ maxRedirects: 0, maxRetries: 0 })
		assert.equal(reply.status(), 201)
		const plan = await reply.json()
		assert.equal(plan.enabled, true)
		assert.ok(Date.parse(plan.next_run) > Date.now())
		committed.push(plan.id)
		if (committed.length === 1) return route.abort('failed')
		return route.fulfill({ response: reply })
	})
	await save().click()
	await expect(dialog().getByRole('alert')).toBeVisible()
	await expect(dialog().locator('[data-title]')).toHaveValue(title('baseline'))
	await expect(save()).toHaveText('Save schedule')
	await expect(save()).toBeEnabled()
	await snap('baseline-unconfirmed')
	await save().click()
	await expect(dialog()).toHaveCount(0)
	assert.deepEqual(keys, [null, null])
	assert.equal(new Set(committed).size, 2)
	const list = await get('/ai/automations')
	assert.equal(list.items.filter((plan) => plan.title === title('baseline')).length, 2)
	assert.equal((await get('/ai/automations', 200, otherHeaders)).total, 0)
	results.push({ case: 'baseline', browserKeys: keys, realCreates: committed.length, distinctPlans: 2 })
}

async function lostReply(suffix, sendFirst) {
	await start(suffix)
	const { writes, stop } = await intercept(async (route, _entry, count, forward) => {
		if (count === 1 && !sendFirst) return route.abort('failed')
		const reply = await forward()
		assert.equal(reply.status(), 201)
		return count === 1 ? route.abort('failed') : route.fulfill({ response: reply })
	})
	try {
		await save().click()
		await expect(status()).toHaveText(noConfirmation)
		await expect(save()).toHaveText(retryText)
		assert.equal((await matching(suffix)).length, sendFirst ? 1 : 0)
		assert.equal(writes.length, 1)
		if (sendFirst) {
			const text = dialog().locator('[data-prompt]')
			await text.fill('A new, still unsubmitted version of the reminder.')
			await expect(save()).toBeDisabled()
			await expect(status()).toContainText('The draft has changed.')
			await button(dialog(), 'Close and keep draft').click()
			const documentBefore = await page.evaluate(() => performance.timeOrigin)
			await navigate('/notes')
			await navigate('/automations')
			assert.equal(await page.evaluate(() => performance.timeOrigin), documentBefore)
			await button(page, 'Review pending schedule').click()
			await expect(text).toHaveValue('A new, still unsubmitted version of the reminder.')
			await expect(save()).toBeDisabled()
			assert.equal(await review(), 200)
			await expect(dialog().getByRole('button', { name: /^Open Future observation committed/ })).toBeVisible()
			assert.equal(writes.length, 1)
			await text.fill(reminder + ' ' + suffix)
		}
		await expect(save()).toBeEnabled()
		await snap(suffix + '-pending')
		await save().click()
		await expect(dialog()).toHaveCount(0)
		verifiedReplay(writes)
		const plans = await matching(suffix)
		assert.equal(plans.length, 1)
		assert.equal(plans[0].id, writes[1].id)
		if (sendFirst) assert.equal(writes[1].id, writes[0].id)
		await get('/ai/automations/' + plans[0].id, 404, otherHeaders)
		const altered = { ...JSON.parse(writes[0].body), title: 'Different content under the same test key' }
		await mutate('POST', '/ai/automations', 409, altered, writes[0].key)
		if (sendFirst) {
			await mutate('POST', '/ai/automations/with-receipt', 400, altered)
			const canonical = await mutate('POST', '/ai/automations', 201, JSON.parse(writes[0].body), writes[0].key)
			assert.equal(canonical.id, plans[0].id)
		}
		results.push({ case: suffix, sameKey: true, sameBody: true, statuses: writes.map((entry) => entry.status), plans: plans.length })
	} finally {
		await stop()
	}
}

async function changedPlan(kind) {
	await start(kind)
	const { writes, stop } = await intercept(async (route, _entry, count, forward) => {
		const reply = await forward()
		assert.equal(reply.status(), count === 1 ? 201 : 409)
		return count === 1 ? route.abort('failed') : route.fulfill({ response: reply })
	})
	try {
		await save().click()
		await expect(status()).toHaveText(noConfirmation)
		const [plan] = await matching(kind)
		const path = '/ai/automations/' + plan.id
		const expected_revision = plan.revision
		if (kind === 'changed') {
			const source = JSON.parse(writes[0].body)
			await mutate('PUT', path, 200, { ...source, prompt: 'A later confirmed change.', expected_revision })
		} else {
			await mutate('DELETE', path, 204, { expected_revision })
		}
		await save().click()
		await expect(status()).toContainText('The original schedule may have changed or been deleted.')
		await expect(dialog().locator('[data-prompt]')).toHaveValue(reminder + ' ' + kind)
		await expect(save()).toBeDisabled()
		verifiedReplay(writes)
		assert.equal(await review(), 200)
		await discard()
		assert.equal((await matching(kind)).length, kind === 'changed' ? 1 : 0)
		if (kind === 'changed') assert.equal((await get(path)).prompt, 'A later confirmed change.')
		results.push({ case: kind, sameKey: true, statuses: writes.map((entry) => entry.status) })
	} finally {
		await stop()
	}
}

async function rejected() {
	await start('rejected')
	const { writes, stop } = await intercept(async (route, entry, count, forward) => {
		const bad = { ...JSON.parse(entry.body), timezone: 'No/Such_Timezone' }
		const reply = await forward(count === 1 ? { postData: bad } : {})
		assert.ok(count === 1 ? [400, 422].includes(reply.status()) : reply.status() === 201)
		return route.fulfill({ response: reply })
	})
	try {
		await save().click()
		await expect(dialog().getByRole('alert')).toHaveText('Check the time, time zone and execution settings.')
		await expect(save()).toHaveText('Save schedule')
		await expect(dialog().locator('[data-prompt]')).toHaveValue(reminder + ' rejected')
		assert.equal((await matching('rejected')).length, 0)
		await dialog().locator('[data-title]').fill(title('corrected'))
		await save().click()
		await expect(dialog()).toHaveCount(0)
		assert.equal(writes.length, 2)
		for (const entry of writes) assert.match(entry.key, UUIDv4)
		assert.notEqual(writes[0].key, writes[1].key)
		assert.equal((await matching('corrected')).length, 1)
		results.push({ case: 'rejected', changedKey: true, statuses: writes.map((entry) => entry.status) })
	} finally {
		await stop()
	}
}

async function compatibility() {
	await start('compatibility')
	const { writes, stop } = await intercept(async (route, _entry, _count, forward) => {
		const reply = await forward()
		assert.equal(reply.status(), 201)
		await route.abort('failed')
	})
	let failRead = true
	const readOutage = (route) => {
		if (route.request().method() === 'GET' && failRead && new URL(route.request().url()).searchParams.has('q'))
			return route.fulfill({ status: 503, json: { message: 'Test directory outage' } })
		return route.fallback()
	}
	await page.route(endpoint, readOutage)
	try {
		await save().click()
		await expect(status()).toHaveText(unavailable)
		await expect(save()).toBeDisabled()
		assert.equal(await review(), 503)
		await expect(dialog().getByRole('alert')).toHaveText('Could not load schedules. Your draft is still here.')
		await expect(button(dialog(), 'Prepare a separate schedule')).toHaveCount(0)
		failRead = false
		assert.equal(await review(), 200)
		const separate = button(dialog(), 'Prepare a separate schedule')
		page.once('dialog', (confirmation) => confirmation.dismiss())
		await separate.click()
		await expect(save()).toBeDisabled()
		page.once('dialog', (confirmation) => confirmation.accept())
		await separate.click()
		await expect(save()).toHaveText('Create a separate schedule')
		await expect(save()).toBeEnabled()
		assert.equal(writes.length, 1, 'preparing a separate schedule does not send a POST')
		await snap('compatibility-reviewed')
		await dialog().getByRole('button', { name: /^Open Future observation compatibility/ }).click()
		await expect(page).toHaveURL(base + '/automations/' + writes[0].id)
		await button(page, 'Review pending schedule').click()
		await expect(dialog().locator('[data-prompt]')).toHaveValue(reminder + ' compatibility')
		await expect(save()).toBeDisabled()
		assert.equal(await review(), 200)
		await discard()
		assert.equal(writes[0].key, undefined)
		assert.equal(writes[0].path, standardPath)
		assert.equal(writes.length, 1)
		assert.equal((await matching('compatibility')).length, 1)
		results.push({ case: 'compatibility', status: writes[0].status, noKey: true, readFailures: 1, plans: 1 })
	} finally {
		await page.unroute(endpoint, readOutage)
		await stop()
	}
}

async function rollover() {
	const infoEndpoint = (url) => url.pathname === api + '/info'
	let capabilityReads = 0
	const advertisesReceipt = async (route) => {
		const reply = await route.fetch({ maxRedirects: 0, maxRetries: 0 })
		const info = await reply.json()
		assert.notEqual(info.automation_creation_receipts, true)
		capabilityReads++
		return route.fulfill({ json: { ...info, automation_creation_receipts: true, creation_receipt_paths: true } })
	}
	await page.route(infoEndpoint, advertisesReceipt)
	await start('rollover')
	const { writes, stop } = await intercept(async (route, _entry, count, forward) => {
		// Establish a truthful original plan on the old server. The first request
		// would have been handled by the receipt-aware instance in a mixed roll-out.
		const reply = await forward(count === 1 ? { url: base + standardPath } : {})
		assert.equal(reply.status(), count === 1 ? 201 : 405)
		return count === 1 ? route.abort('failed') : route.fulfill({ response: reply })
	})
	try {
		await save().click()
		await expect(status()).toHaveText(noConfirmation)
		const readsBefore = capabilityReads
		await save().click()
		await expect(status()).toHaveText(unavailable)
		await expect(save()).toBeDisabled()
		assert.ok(capabilityReads > readsBefore)
		verifiedReplay(writes)
		assert.deepEqual(writes.map((entry) => entry.status), [201, 405])
		assert.equal(await review(), 200)
		await snap('rollover-refused')
		await discard()
		assert.equal(writes.length, 2, 'no fallback to ordinary POST after losing the new server')
		assert.equal((await matching('rollover')).length, 1)
		results.push({ case: 'rollover', sameKey: true, sameBody: true, realOldStatus: 405, fallbackPosts: 0, plans: 1 })
	} finally {
		await page.unroute(infoEndpoint, advertisesReceipt)
		await stop()
	}
}

async function downgrade() {
	await start('downgrade')
	const { writes, stop } = await intercept(async (route, _entry, _count, forward) => {
		assert.equal((await forward()).status(), 201)
		await route.abort('failed')
	})
	const infoEndpoint = (url) => url.pathname === api + '/info'
	let capabilityChecked = false
	const oldCapability = async (route) => {
		const reply = await route.fetch({ maxRedirects: 0, maxRetries: 0 })
		const info = await reply.json()
		assert.equal(info.automation_creation_receipts, true)
		assert.equal(info.creation_receipt_paths, true)
		delete info.creation_receipt_paths
		capabilityChecked = true
		return route.fulfill({ json: info })
	}
	try {
		await save().click()
		await expect(status()).toHaveText(noConfirmation)
		await page.route(infoEndpoint, oldCapability, { times: 1 })
		await save().click()
		await expect(status()).toHaveText(unavailable)
		await expect(save()).toBeDisabled()
		assert.equal(capabilityChecked, true)
		assert.equal(writes.length, 1)
		assert.match(writes[0].key, UUIDv4)
		assert.equal(await review(), 200)
		await discard()
		assert.equal((await matching('downgrade')).length, 1)
		results.push({ case: 'downgrade', checkedCapabilityAgain: true, retryPosts: 0, plans: 1 })
	} finally {
		await page.unroute(infoEndpoint, oldCapability)
		await stop()
	}
}

async function signOut(tab) {
	await button(tab, 'Account and display').click()
	await button(tab.getByRole('dialog'), 'Sign out').click()
	await expect(button(tab, 'Sign in')).toBeVisible()
}

async function signIn(tab, user) {
	try {
		await tab.locator('input[autocomplete=username]:visible').fill(user.username)
		await tab.locator('#password').fill(user.password)
	} catch {
		throw new Error('Second tab sign-in fields were unavailable')
	}
	await button(tab, 'Sign in').click()
	await expect(button(tab, 'Account and display')).toBeVisible()
}

async function accounts() {
	await start('account')
	const { writes, stop } = await intercept(async (route, _entry, _count, forward) => {
		assert.equal((await forward()).status(), 201)
		await route.abort('failed')
	})
	const tab = await context.newPage()
	try {
		await save().click()
		await expect(status()).toHaveText(noConfirmation)
		await dialog().locator('[data-prompt]').fill('Private replacement in the first account only.')
		await expect(save()).toBeDisabled()
		assert.equal(writes.length, 1)
		const sameDocument = await page.evaluate(() => performance.timeOrigin)
		await tab.goto('/automations')
		await button(tab, 'Account and display').waitFor()
		await signOut(tab)
		await expect(button(page, 'Sign in')).toBeVisible()
		await expect(dialog()).toHaveCount(0)
		assert.equal(await page.evaluate(() => performance.timeOrigin), sameDocument)
		await signIn(tab, other)
		await tab.goto('/automations')
		await button(tab, 'New schedule').click()
		const otherDraft = tab.getByRole('dialog', { name: 'New schedule' })
		await expect(otherDraft.locator('[data-title]')).toHaveValue('')
		await expect(otherDraft.locator('[data-prompt]')).toHaveValue('')
		await expect(otherDraft.getByRole('button', { name: retryText })).toHaveCount(0)
		await button(otherDraft, 'Cancel').click()
		await get('/ai/automations/' + writes[0].id, 404, otherHeaders)
		assert.equal((await get('/ai/automations', 200, otherHeaders)).total, 0)
		await signOut(tab)
		await signIn(tab, owner)
		await page.goto('/automations')
		await button(page, 'New schedule').click()
		await expect(dialog().locator('[data-prompt]')).toHaveValue('')
		await expect(button(dialog(), retryText)).toHaveCount(0)
		await button(dialog(), 'Cancel').click()
		assert.equal((await matching('account')).length, 1)
		assert.equal(writes.length, 1)
		results.push({ case: 'account', inSameDocument: true, draftCleared: true, plansForOtherAccount: 0 })
	} finally {
		await stop()
		await tab.close()
	}
}

async function deadline() {
	await page.clock.install({ time: new Date() })
	await start('deadline')
	const { writes, stop } = await intercept(async (route, _entry, count, forward) => {
		if (count === 1) return route.abort('failed')
		const reply = await forward()
		assert.equal(reply.status(), 201)
		return route.fulfill({ response: reply })
	})
	const infoEndpoint = (url) => url.pathname === api + '/info'
	let waiting = false
	let releaseInfo
	const gate = new Promise((resolve) => (releaseInfo = resolve))
	const delayedInfo = async (route) => {
		const reply = await route.fetch({ maxRedirects: 0, maxRetries: 0 })
		const info = await reply.json()
		assert.equal(info.automation_creation_receipts, true)
		assert.equal(info.creation_receipt_paths, true)
		waiting = true
		await gate
		return route.fulfill({ response: reply })
	}
	try {
		await save().click()
		await expect(status()).toHaveText(noConfirmation)
		await page.clock.fastForward(9 * 60_000 + 30_000)
		await expect(save()).toBeEnabled()
		await page.route(infoEndpoint, delayedInfo, { times: 1 })
		await save().click()
		await expect.poll(() => waiting).toBe(true)
		await page.clock.fastForward(31_000)
		releaseInfo()
		await expect(status()).toHaveText(unavailable)
		await expect(check()).toBeEnabled()
		await expect(save()).toBeDisabled()
		assert.equal(writes.length, 1)
		assert.equal((await matching('deadline')).length, 0)
		assert.equal(await review(), 200)
		await expect(dialog().getByText('There are no current matches. The original request may still be processing.')).toBeVisible()
		page.once('dialog', (confirmation) => confirmation.accept())
		await button(dialog(), 'Prepare a separate schedule').click()
		await expect(save()).toHaveText('Create a separate schedule')
		assert.equal(writes.length, 1)
		await snap('deadline-expired')
		await save().click()
		await expect(dialog()).toHaveCount(0)
		assert.equal(writes.length, 2)
		for (const entry of writes) assert.match(entry.key, UUIDv4)
		assert.deepEqual(writes.map((entry) => entry.path), [receiptPath, receiptPath])
		assert.notEqual(writes[0].key, writes[1].key)
		assert.equal(writes[0].body, writes[1].body)
		assert.equal((await matching('deadline')).length, 1)
		results.push({ case: 'deadline', crossedWhileCheckingInfo: true, retryPosts: 0, intentionalNewKey: true, plans: 1 })
	} finally {
		releaseInfo()
		await page.unroute(infoEndpoint, delayedInfo)
		await stop()
	}
}

try {
	if (mode === 'baseline') await baseline()
	else if (mode === 'compatibility') await compatibility()
	else if (mode === 'rollover') await rollover()
	else {
		await lostReply('committed', true)
		await lostReply('blocked', false)
		await changedPlan('changed')
		await changedPlan('deleted')
		await rejected()
		await downgrade()
		await accounts()
		await deadline()
	}
	assert.deepEqual(issues, [])
} catch (error) {
	await snap('failed').catch(() => {})
	let diagnostic = String(error.stack)
	for (const { username, password } of users)
		diagnostic = diagnostic.replaceAll(username, '[synthetic account]').replaceAll(password, '[credential]')
	console.error(diagnostic)
	process.exitCode = 1
} finally {
	await writeFile(join(evidence, 'browser.json'), JSON.stringify({ results, issues }, null, 2) + '\n')
	await observer.dispose()
	await browser.close()
}
