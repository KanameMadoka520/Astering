import assert from 'node:assert/strict'
import { access, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { chromium, expect as playwrightExpect } from '@playwright/test'

const { base, evidence, users, signals, plan, experience } = JSON.parse(await readFile('/dev/stdin', 'utf8'))
assert.match(base, /^http:\/\/127\.0\.0\.1:\d+$/)
const api = '/api/v2'
const browser = await chromium.launch({ executablePath: process.env.BROWSER_PATH })
const expect = playwrightExpect.configure({ timeout: 10_000 })
const pageContext = await browser.newContext({
	baseURL: base,
	locale: 'en-US',
	reducedMotion: 'reduce',
	serviceWorkers: 'block',
	viewport: { width: 390, height: 844 },
	isMobile: true,
	hasTouch: true,
})
const browserObserver = await browser.newContext({ baseURL: base, serviceWorkers: 'block' })
const page = await pageContext.newPage()
const endpoint = api + plan
const path = '/automations/' + plan.split('/').at(-1)
const run = page.locator('[data-run]')
const history = page.locator('[data-history]')
const noConfirmation = page.getByText('No confirmation. Check the history before retrying.', { exact: true })
const incompatible = page.getByText(
	'The current server cannot confirm the original run. Check the history before retrying.',
	{ exact: true },
)
const invalidParameters = page.getByText('Check the time, time zone and execution settings.', { exact: true })
const historyShortcut = page.getByRole('button', { name: 'View run history', exact: true })
const sent = []
const phases = []
const failures = []
page.on('response', (res) => {
	if (res.status() >= 400) failures.push([res.status(), new URL(res.url()).pathname])
})
page.on('requestfailed', (req) => failures.push([req.failure()?.errorText, new URL(req.url()).pathname]))
const issues = []
const fixed = experience === 'fixed'
let invalidNext = false
let hasHistoryShortcut = false

async function waitFor(name) {
	await expect
		.poll(
			() =>
				access(join(signals, name + '.start')).then(
					() => true,
					() => false,
				),
			{
				timeout: 22_000,
			},
		)
		.toBe(true)
}
async function phase(name, task) {
	await waitFor(name)
	await task()
	phases.push(name)
	await writeFile(
		join(evidence, 'browser.json'),
		JSON.stringify(
			{
				phases,
				sent,
				failures,
				issues,
				path: page.url().startsWith(base) ? new URL(page.url()).pathname : 'none',
			},
			null,
			2,
		),
	)
	await writeFile(join(signals, name + '.done'), '')
}
async function readHistory(headers, count) {
	let value
	await expect
		.poll(async () => {
			const response = await browserObserver.request.get(endpoint + '/runs', { headers, maxRedirects: 0 })
			assert.equal(response.status(), 200)
			value = await response.json()
			return [value.total, value.items.filter((row) => row.finished).length]
		})
		.toEqual([count, count])
	for (const item of value.items) {
		assert.equal(item.error_code, 'MODEL_NOT_CONFIGURED')
		assert.equal(item.trigger, 'manual')
		assert.equal(item.notification_status, 'none')
		assert.ok(!item.conversation_id)
	}
	return value.items
}

try {
	await pageContext.route('**/*', (route) => {
		const url = new URL(route.request().url())
		if (url.origin === base || ['data:', 'blob:'].includes(url.protocol)) return route.fallback()
		issues.push('external request')
		return route.abort()
	})
	page.on('pageerror', (error) => issues.push(error.name))
	await page.route('**/api/v2/ai/automations/*/run', async (route) => {
		if (route.request().url() !== base + endpoint + '/run') return route.abort()
		const config = route.request().postDataJSON()
		if (invalidNext) {
			config.plan_revision = 0
			invalidNext = false
		}
		const response = await route.fetch({ postData: config, maxRedirects: 0, maxRetries: 0 })
		const body = await response.json()
		const n = sent.length
		sent.push({
			status: response.status(),
			request_id: config.request_id,
			revision: config.plan_revision,
			receipt: body.id ?? null,
			title: body.title ?? null,
			detail: body.detail ?? null,
			errors: body.errors?.map(({ location, message }) => [location, message]) ?? [],
		})
		if (!n) await route.abort('failed')
		else await route.fulfill({ response })
	})
	let token
	let stamp
	await phase('candidate', async () => {
		await page.goto(base + '/login', { waitUntil: 'domcontentloaded' })
		await page
			.locator('input[autocomplete=username], #username')
			.first()
			.fill(users[0].username, { timeout: 12_000 })
		await page.locator('#password').fill(users[0].password)
		await page.getByRole('button', { name: 'Sign in', exact: true }).tap()
		await expect(page).not.toHaveURL(/\/login/)
		const signedIn = await browserObserver.request.post(api + '/login', {
			data: { username: users[0].username, password: users[0].password },
			maxRedirects: 0,
		})
		assert.equal(signedIn.status(), 200)
		token = { Authorization: 'Bearer ' + (await signedIn.json()).token }
		await page.goto(base + path, { waitUntil: 'domcontentloaded' })
		await expect(run).toHaveText('Run now')
		stamp = await page.evaluate(() => performance.timeOrigin)
		await run.tap()
		await expect(noConfirmation).toBeVisible()
		await expect(run).toHaveText('Retry same run')
		// Old comparison frontends predate the history shortcut.
		hasHistoryShortcut = await historyShortcut.isVisible()
		if (hasHistoryShortcut) {
			await historyShortcut.tap()
			await expect(page.getByRole('heading', { name: /^Run history/ })).toBeFocused()
		}
		assert.equal(sent.length, 1)
		assert.equal(sent[0].status, 201)
		assert.ok(Number.isInteger(sent[0].revision))
		assert.equal((await readHistory(token, 1))[0].id, sent[0].receipt)
	})
	await phase('legacy', async () => {
		assert.equal((await readHistory(token, 1))[0].id, sent[0].receipt)
		await expect(history).toHaveCount(1)
		const posts = sent.length
		const detail = page.waitForResponse(
			(response) =>
				response.request().method() === 'GET' &&
				response.url() === base + endpoint + '/runs/' + sent[0].receipt,
		)
		await history.first().tap()
		assert.equal((await detail).status(), 200)
		await expect(page.locator('[data-receipt]')).toBeVisible()
		await expect(history.first()).toHaveAttribute('aria-expanded', 'true')
		assert.equal(sent.length, posts)
		await run.tap()
		await expect(fixed ? incompatible : invalidParameters).toBeVisible()
		if (hasHistoryShortcut && fixed) await expect(historyShortcut).toBeVisible()
		if (fixed) await expect(run).toHaveText('Retry same run')
		else await expect(run).toHaveText('Run now')
		assert.equal(sent[1].status, 422)
		assert.equal(sent[1].request_id, sent[0].request_id)
		assert.equal(sent[1].revision, sent[0].revision)
		assert.equal((await readHistory(token, 1))[0].id, sent[0].receipt)
		await page.screenshot({ path: join(evidence, 'old-response.png') })
	})
	await phase('returned', async () => {
		assert.equal(await page.evaluate(() => performance.timeOrigin), stamp)
		await run.tap()
		const feedback = hasHistoryShortcut
			? 'Run failed. Check the run details.'
			: 'Run accepted. You can leave this page.'
		await expect(page.getByText(feedback, { exact: true })).toBeVisible()
		await expect(historyShortcut).toHaveCount(0)
		await expect(run).toHaveText('Run now')
		assert.equal(sent.length, 3)
		assert.equal(sent[2].status, 201)
		assert.equal(sent[2].revision, sent[0].revision)
		assert.equal(sent[2].request_id === sent[0].request_id, fixed)
		assert.equal(sent[2].receipt === sent[0].receipt, fixed)
		assert.deepEqual(issues, [])
		await readHistory(token, fixed ? 1 : 2)
		await page.screenshot({ path: join(evidence, 'after-return.png') })
		if (fixed) {
			invalidNext = true
			await run.tap()
			await expect(invalidParameters).toBeVisible()
			await expect(incompatible).toHaveCount(0)
			await expect(run).toHaveText('Run now')
			assert.equal(sent[3].status, 422)
			assert.equal(sent[3].revision, 0)
			assert.notEqual(sent[3].request_id, sent[0].request_id)
			await readHistory(token, 1)
			await page.screenshot({ path: join(evidence, 'invalid-new-request.png') })
		}
	})
} catch (error) {
	await page.screenshot({ path: join(evidence, 'failure.png') }).catch(() => undefined)
	throw error
} finally {
	await writeFile(
		join(evidence, 'browser.json'),
		JSON.stringify(
			{
				phases,
				sent,
				failures,
				issues,
				path: page.url().startsWith(base) ? new URL(page.url()).pathname : 'none',
			},
			null,
			2,
		),
	)
	await browserObserver.close()
	await pageContext.close()
	await browser.close()
}
