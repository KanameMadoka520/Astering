import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect as baseExpect } from '@playwright/test'
import { verifyDisplayPreferences } from './arona-live-display.mjs'
import {
	api,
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

const expect = baseExpect.configure({ timeout: 14_000 })
const legacy = process.env.ARONA_LEGACY_TIMELINE === '1'
const width = engine === 'webkit' ? 390 : 1440
const compact = width < 600
const title = 'Read the field survey'
const projectTitle = 'Visible timeline project'
const foreignTitle = "Other account's private field marker"
const privateField = 'synthetic-private-provider-field'
const cards = ['Prepare the field brief', 'Check the survey markers']
const publicRounds = [
	'I will locate the survey project.',
	'I will check both saved cards.',
	'I will verify whether the final reference is available.',
]
const opening = 'Both survey cards were checked.'
const answer = opening + ' The unavailable reference was left out.'
const context = await browser.newContext({
	baseURL: base,
	locale: 'en',
	viewport: { width, height: 900 },
	isMobile: compact,
	hasTouch: compact,
	serviceWorkers: 'block',
})
const outside = await browser.newContext({ baseURL: base })
const page = await context.newPage()
const channel = process.env.ARONA_PRIVATE_MODE
assert.ok(channel?.endsWith('/peer/mode'))
const issues = []
const activate = (item) => (compact ? item.tap() : item.click())
const form = page.locator('input[autocomplete=username]')
const input = legacy
	? page.getByLabel('Your request', { exact: true })
	: page.locator('.ar-composer textarea')

async function earlier(scope, receipts = false) {
	const stages = scope.locator(legacy ? '.timeline-step' : '.ar-phases .phase')
	for (const [index, text] of publicRounds.entries()) {
		const publicText = stages.nth(index).locator(legacy ? '.step-reply' : '[data-intermediate]')
		await expect(publicText).toHaveText(text)
	}
	const successful = legacy
		? stages.nth(1).locator('.tool-row.is-succeeded details')
		: stages
				.nth(1)
				.locator('details')
				.filter({ has: page.locator('summary').filter({ hasText: /get_task · Completed/ }) })
	await expect(successful).toHaveCount(2)
	const failed = legacy
		? stages.nth(2).locator('.tool-row.is-failed')
		: stages
				.nth(2)
				.locator('summary')
				.filter({ hasText: /get_task · Failed/ })
	await expect(failed).toHaveCount(1)
	if (receipts) {
		const titles = []
		for (const details of await successful.all()) {
			if (!(await details.evaluate((node) => node.open))) await details.locator('summary').click()
			const result = details.locator('pre').last()
			await expect(result).toBeVisible()
			const rendered = await result.textContent()
			const match = cards.filter((title) => rendered.includes(title))
			assert.equal(match.length, 1, 'each expanded receipt describes exactly one of the two cards')
			titles.push(match[0])
		}
		assert.deepEqual(titles.sort(), [...cards].sort())
	}
	await expect(scope.getByText(foreignTitle, { exact: true })).toHaveCount(0)
}

try {
	await sameOrigin(context, issues)
	await sameOrigin(outside, issues)
	await context.routeWebSocket(
		(url) => url.host !== new URL(base).host,
		(socket) => {
			issues.push('external WebSocket')
			return socket.close()
		},
	)
	page.on('pageerror', (error) => issues.push(error.name))
	const headers = await login(context, users[0])
	const visitor = await login(outside, users[1])
	const request = async (path, data, actor = headers) => {
		const result = await context.request.fetch(path, { headers: actor, method: data ? 'POST' : 'GET', data })
		assert.ok([200, 201].includes(result.status()), `${path} HTTP ${result.status()}`)
		return result.json()
	}
	const project = await request(api + '/projects', { title: projectTitle })
	const outsideProject = await request(api + '/projects', { title: 'Private timeline project' }, visitor)
	const task = (id, name, actor) => request(`${api}/projects/${id}/tasks`, { title: name }, actor)
	const [first, second, foreign] = await Promise.all([
		task(project.id, cards[0]),
		task(project.id, cards[1]),
		task(outsideProject.id, foreignTitle, visitor),
	])
	assert.ok(
		[403, 404].includes((await context.request.get(`${api}/tasks/${foreign.id}`, { headers })).status()),
	)
	const chat = await request(chats, { title })
	const detail = `${chats}/${chat.id}`
	if (legacy) {
		await page.addInitScript(
			({ origin, token }) => {
				localStorage.setItem('API_URL', origin)
				localStorage.setItem('token', token)
				Object.assign(window, { API_URL: origin })
			},
			{ origin: base, token: headers.Authorization.slice('Bearer '.length) },
		)
	} else await english(page, users[0].uid)
	let writes = 0
	let streams = 0
	page.on('request', (event) => {
		if (event.method() === 'POST' && new URL(event.url()).pathname === detail + '/messages') writes++
	})
	page.on('response', (event) => {
		if (
			new URL(event.url()).pathname === detail + '/events' &&
			event.headers()['content-type']?.startsWith('text/event-stream')
		)
			streams++
	})
	await page.goto(base + '/ai?chat=' + chat.id)
	const retry = page.getByRole('button', { name: 'Reload page', exact: true })
	await form.or(input).or(retry).first().waitFor()
	if (await retry.isVisible()) await retry.click()
	if (await form.isVisible()) {
		await form.fill(users[0].username)
		await page.locator('#password').fill(users[0].password)
		await page.locator('button[type=submit]').click()
	}
	await input.fill(`Inspect fixture project ${project.id} cards ${first.id}, ${second.id} and ${foreign.id}.`)
	await activate(page.getByRole('button', { name: legacy ? 'Send request' : 'Send', exact: true }))
	await expect(page.getByText(opening, { exact: true })).toBeVisible()
	await earlier(page, true)
	const live = (await request(detail)).turns[0]
	assert.equal(live.status, 'running')
	assert.deepEqual(
		live.result.actions.map(({ round, success }) => [round, success]),
		[
			[1, true],
			[2, true],
			[2, true],
			[3, false],
		],
	)
	assert.equal(JSON.stringify(live).includes(privateField), legacy)
	assert.equal(JSON.stringify(live).includes(foreignTitle), false)
	if (!legacy) await expect(page.getByText(privateField, { exact: true })).toHaveCount(0)
	await writeFile(channel, 'finish-visible-timeline')
	await expect(page.getByText(answer, { exact: true })).toHaveCount(1)
	await expect.poll(async () => (await request(detail)).turns[0].status).toBe('completed')
	await page.reload()
	await expect(page.getByText(answer, { exact: true })).toHaveCount(1)
	await earlier(page)
	if (!legacy) {
		const readPreferences = async () => (await request(api + '/ai/preferences')).revision
		const prior = await readPreferences()
		await verifyDisplayPreferences(page, {
			answer,
			cards,
			issues,
			viewport: { width, height: 900 },
			isMobile: compact,
		})
		assert.equal(await readPreferences(), prior)
	}
	await page.setViewportSize({ width: 320, height: 800 })
	await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
	await page.screenshot({ path: join(evidence, 'timeline-history-at-320.png') })
	await page.setViewportSize({ width, height: 900 })
	await page.goto(base + '/user/settings/general')
	await activate(
		page.getByRole('button', { name: legacy ? 'Open floating Arona' : 'Open Arona panel', exact: true }),
	)
	const dock = page.getByRole(legacy ? 'region' : 'dialog', {
		name: legacy ? 'Arona' : 'Arona panel',
		exact: true,
	})
	await activate(
		dock.getByRole('button', { name: legacy ? 'Conversations' : 'Conversation history', exact: true }),
	)
	const link = legacy ? `li[data-chat-id="${chat.id}"] .history-link` : `.ar-entry a[href*="${chat.id}"]`
	await activate(dock.locator(link))
	await expect(dock.getByText(answer, { exact: true })).toHaveCount(1)
	await earlier(dock, true)
	const final = (await request(detail)).turns
	assert.equal(final.length, 1)
	assert.equal(final[0].id, live.id)
	assert.equal(writes, 1)
	assert.ok(streams > 0)
	assert.deepEqual(issues, [])
	console.log(
		'PASS actual four public rounds, separate repeated tool receipts, permission refusal, reload and floating history',
		legacy ? '.81' : '3.0',
		engine,
		width,
	)
} catch (error) {
	await page.screenshot({ path: join(evidence, 'timeline-visible-failure.png') }).catch(() => {})
	throw error
} finally {
	await writeFile(channel, 'finish-visible-timeline')
	await outside.close()
	await browser.close()
}
