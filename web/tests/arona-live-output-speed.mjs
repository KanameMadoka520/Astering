import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect as baseExpect } from '@playwright/test'
import {
	base,
	browser,
	chats,
	engine,
	english,
	evidence,
	login,
	sameOrigin,
	users,
} from './arona-flow-lab.mjs'

const expect = baseExpect.configure({ timeout: 10000 })
const width = Number(process.env.ARONA_SPEED_WIDTH ?? (engine === 'webkit' ? 320 : 1440))
assert.ok([320, 390, 1440].includes(width))
const context = await browser.newContext({
	baseURL: base,
	locale: 'en',
	viewport: { width, height: 900 },
	isMobile: width < 768,
	hasTouch: width < 768,
	serviceWorkers: 'block',
})
const page = await context.newPage()
page.setDefaultTimeout(10000)
const issues = []
const phases = []
const mode = process.env.ARONA_PRIVATE_MODE
assert.ok(mode?.endsWith('/peer/mode'))
const button = (name) => page.getByRole('button', { name, exact: true })
const input = page.locator('.ar-composer textarea')
const summary = (turn) =>
	row(turn)
		.locator('summary')
		.filter({
			hasText: /^(Visible output speed|Request-average speed|Output speed) · /,
		})
const row = (turn) => page.getByRole('article', { name: 'Turn ' + turn, exact: true })
const rate = new Intl.NumberFormat('en', { minimumFractionDigits: 1, maximumFractionDigits: 1 })
const elapsed = new Intl.NumberFormat('en', { maximumFractionDigits: 3 })
page.on('pageerror', (error) => issues.push(error.name))

async function centered(name) {
	const control = button(name)
	await expect(control).toBeVisible()
	const offset = await control.evaluate((node) => {
		const outer = node.getBoundingClientRect()
		const icon = node.querySelector('svg').getBoundingClientRect()
		return [
			Math.abs(outer.left + outer.width / 2 - icon.left - icon.width / 2),
			Math.abs(outer.top + outer.height / 2 - icon.top - icon.height / 2),
		]
	})
	assert.ok(
		offset.every((value) => value < 0.75),
		name + ' icon offset ' + offset.join(', '),
	)
}

async function send(text) {
	await input.fill(text)
	await button('Send').click()
}

async function choose(id) {
	await button('Choose profile and model').click()
	const config = page.getByRole('dialog', { name: 'Profile and model', exact: true })
	await config
		.locator('select')
		.filter({ has: page.locator('option[value=arona-non-streaming]') })
		.selectOption(id)
	await page.keyboard.press('Escape')
	await expect(config).toBeHidden()
}

try {
	await sameOrigin(context, issues)
	await english(page, users[0].uid)
	await writeFile(mode, 'hold-output-speed')
	const headers = await login(context, users[0])
	const made = await context.request.post(chats, { headers, data: { title: 'Reported output measurements' } })
	assert.equal(made.status(), 201)
	const { id } = await made.json()
	const detail = async () => {
		const response = await context.request.get(chats + '/' + id, { headers })
		assert.equal(response.status(), 200)
		return response.json()
	}
	async function finished(turn) {
		await expect.poll(async () => (await detail()).turns[turn - 1]?.status).toBe('completed')
		return (await detail()).turns[turn - 1].result
	}
	const streams = []
	page.on('response', (response) => {
		if (new URL(response.url()).pathname === chats + '/' + id + '/events')
			streams.push(response.headers()['content-type'])
	})
	await page.goto(base + '/ai?chat=' + id)
	const username = page.locator('input[autocomplete=username]')
	await username.or(input).first().waitFor()
	if (await username.isVisible()) {
		await username.fill(users[0].username)
		await page.locator('#password').fill(users[0].password)
		await page.locator('button[type=submit]').click()
	}
	await centered('Send')
	await centered('Manage conversation')

	phases.push('real tool discovery and public output from the following request remain visible while running')
	await send('Measure the reply after an earlier tool round.')
	await expect(row(1).getByText('Streaming the final', { exact: true })).toBeVisible()
	await centered('Stop')
	await centered('Steer')
	await centered('Manage conversation')
	await expect(summary(1)).toHaveCount(0)
	assert.equal((await detail()).turns[0].status, 'running')
	await page.screenshot({ path: join(evidence, 'output-speed-running.png') })
	await writeFile(mode, 'release-output-speed')

	phases.push('completed visible rate uses actual provider counters from only the final request')
	const first = await finished(1)
	const [tool, answer] = first.steps
	assert.equal(first.steps.length, 2)
	assert.equal(tool.usage.output, 999)
	assert.ok(tool.duration_ms >= 1000)
	assert.equal(answer.streaming, true)
	assert.equal(answer.usage.output, 101)
	assert.equal(answer.usage.reasoning, 25)
	const visible = answer.usage.output - answer.usage.reasoning
	const interval = (answer.duration_ms - answer.first_text_ms) / 1000
	assert.ok(interval > 0 && first.duration_ms > answer.duration_ms)
	const visibleLabel = 'Visible output speed · ' + rate.format((visible - 1) / interval) + ' tokens/s'
	await expect(summary(1)).toHaveText(visibleLabel)
	await expect(row(1).getByText('(' + visible + ' − 1) ÷ ' + elapsed.format(interval) + ' s')).toBeHidden()
	await summary(1).press('Enter')
	await expect(row(1).getByText('(' + visible + ' − 1) ÷ ' + elapsed.format(interval) + ' s')).toBeVisible()
	await expect(row(1).getByText('Model · arona-lab', { exact: true })).toBeVisible()
	await page.screenshot({ path: join(evidence, 'output-speed-stream.png') })
	assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
	await summary(1).press('Enter')
	await page.reload({ waitUntil: 'domcontentloaded' })
	await expect(summary(1)).toHaveText(visibleLabel)

	phases.push('select a real non-streaming model connection and verify request-average speed')
	await choose('arona-non-streaming')
	await send('Measure the non-streaming reply.')
	const second = (await finished(2)).steps.at(-1)
	assert.equal(second.streaming, false)
	assert.equal(second.requested_streaming, false)
	assert.equal(second.usage.output, 101)
	const duration = second.duration_ms / 1000
	assert.ok(duration > 0)
	await expect(summary(2)).toHaveText('Request-average speed · ' + rate.format(101 / duration) + ' tokens/s')
	await summary(2).click()
	await expect(row(2).getByText('101 ÷ ' + elapsed.format(duration) + ' s')).toBeVisible()
	await summary(2).click()

	phases.push('an actual input-only report leaves speed unavailable and explains the missing output count')
	await choose('arona-fixture')
	await send('Reply without reporting output tokens.')
	const third = (await finished(3)).steps.at(-1)
	assert.equal(third.usage.input, 280)
	assert.equal(third.usage.output_reported, false)
	await expect(summary(3)).toHaveText('Output speed · Unavailable')
	await summary(3).click()
	await expect(row(3).getByText('The provider did not report complete output token counts.')).toBeVisible()
	assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
	await page.screenshot({ path: join(evidence, 'output-speed-unavailable.png') })
	assert.ok(streams.some((type) => type?.startsWith('text/event-stream')))
	assert.deepEqual(issues, [])
	console.log(
		'PASS centered controls and actual final-response rate, request average, missing usage and reload',
		engine,
		width,
	)
} catch (error) {
	console.log('Output speed phases:', phases)
	await page.screenshot({ path: join(evidence, 'output-speed-failure.png') }).catch(() => {})
	throw error
} finally {
	await writeFile(mode, 'release-output-speed')
	await context.close()
	await browser.close()
}
