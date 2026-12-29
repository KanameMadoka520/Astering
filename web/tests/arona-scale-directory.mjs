import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect as baseExpect } from '@playwright/test'
import { base, browser, chats, engine, english, evidence, login, sameOrigin, users } from './arona-flow-lab.mjs'

const expect = baseExpect.configure({ timeout: 14_000 })
const width = engine === 'webkit' ? 390 : 1440
const options = {
	baseURL: base, locale: 'en', viewport: { width, height: 844 }, serviceWorkers: 'block',
	isMobile: engine === 'webkit', hasTouch: engine === 'webkit',
}
const viewer = await browser.newContext(options)
const actor = await browser.newContext(options)
const page = await viewer.newPage()
const mode = process.env.ARONA_PRIVATE_MODE
const user = users[0]
const working = user.working
const title = 'Atlas 断面 00005'
const baseline = process.env.ARONA_SCALE_EXPECT === 'directory-baseline'
const temporaryFailure = process.env.ARONA_SCALE_EXPECT === 'directory-fault'
const refreshError = 'Could not refresh this page of conversations.'
const finishesAt = 'The paced survey report has reached its final line.'
const issues = []
const statuses = []
let unrelatedStreams = 0
let faultArmed = false
let injected = false
assert.ok(mode?.endsWith('/peer/mode') && working && user.conversation !== working)

page.setDefaultTimeout(13_000)
page.on('pageerror', (error) => issues.push(error.name))
page.on('response', (response) => {
	const url = new URL(response.url())
	if (url.pathname === chats && url.searchParams.get('q') === title) statuses.push(response.status())
})
page.on('request', (request) => {
	if (new URL(request.url()).pathname === `${chats}/${working}/events`) unrelatedStreams++
})

try {
	await sameOrigin(viewer, issues)
	await sameOrigin(actor, issues)
	await english(page, user.uid)
	if (temporaryFailure) {
		await page.route((url) => url.pathname === chats && url.searchParams.get('q') === title, (route) => {
			if (!faultArmed || injected) return route.continue()
			injected = true
			return route.fulfill({
				status: 503,
				contentType: 'application/json',
				json: { message: 'Synthetic directory outage' },
			})
		})
	}
	const actorHeaders = await login(actor, user)
	const read = async () => {
		const response = await actor.request.get(`${chats}/${working}`, { headers: actorHeaders })
		try {
			assert.equal(response.status(), 200)
			const { turns, unread, latest_reply_id } = await response.json()
			return { status: turns.at(-1)?.status, unread, reply: latest_reply_id }
		} finally {
			await response.dispose()
		}
	}
	const previous = await read()
	assert.ok(previous.reply)
	if (previous.unread) {
		const accepted = await actor.request.post(`${chats}/${working}/read`, {
			headers: actorHeaders,
			data: { through_reply_id: previous.reply },
		})
		try {
			assert.equal(accepted.status(), 200)
		} finally {
			await accepted.dispose()
		}
	}
	assert.equal((await read()).unread, false)
	await writeFile(mode, 'begin-scale')
	const response = await actor.request.post(`${chats}/${working}/messages`, {
		headers: actorHeaders,
		data: {
			message: 'Write the final paced survey report.', request_id: randomUUID(),
			mode: 'read', connection_id: 'arona-fixture',
		},
	})
	try {
		assert.equal(response.status(), 201)
	} finally {
		await response.dispose()
	}
	assert.equal((await read()).status, 'running')
	await page.goto(base + '/ai?chat=' + user.conversation, { waitUntil: 'domcontentloaded' })
	const loginInput = page.locator('input[autocomplete=username]')
	const composer = page.locator('.ar-composer textarea')
	await loginInput.or(composer).first().waitFor()
	if (await loginInput.isVisible()) {
		await loginInput.fill(user.username)
		await page.locator('#password').fill(user.password)
		await page.locator('button[type=submit]').click()
	}
	await expect(composer).toBeVisible()
	const directory = page.getByRole('complementary', { name: 'Conversations', exact: true })
	if (!(await directory.isVisible()))
		await page.getByRole('button', { name: 'Conversation history', exact: true }).click()
	await directory.getByRole('button', { name: 'All', exact: true }).click()
	await expect(directory.locator('header .digits')).toHaveText('10000')
	const search = directory.getByRole('textbox', { name: 'Search conversations', exact: true })
	await search.fill(title)
	const row = directory.getByRole('link', { name: new RegExp(title) })
	await expect(row.getByText('Working', { exact: true })).toBeVisible()
	await expect(search).toBeFocused()
	const known = statuses.length
	assert.equal(known, 1)
	assert.equal(unrelatedStreams, 0)
	if (temporaryFailure) {
		faultArmed = true
		await expect(directory.getByText(refreshError, { exact: true })).toBeVisible()
		await expect(row.getByText('Working', { exact: true })).toBeVisible()
		await expect(search).toBeFocused()
		assert.ok(injected)
	}
	await writeFile(mode, 'finish-scale')
	await expect.poll(async () => (await read()).status).toBe('completed')
	const result = await read()
	assert.ok(result.unread && result.reply && result.reply !== previous.reply)

	if (baseline) {
		// The old candidate retains its stale Working badge through two .81 poll intervals.
		await page.waitForTimeout(6_050)
		await expect(row.getByText('Working', { exact: true })).toBeVisible()
		assert.equal(statuses.length, known)
		console.log('Confirmed stale Working badge with complete, unread real result')
		await page.screenshot({ path: join(evidence, 'directory-stale-working.png') })
	} else {
		await expect(row.getByText('Unread', { exact: true })).toBeVisible()
		await expect(row.getByText('Working', { exact: true })).toHaveCount(0)
		await expect(directory.getByText(refreshError, { exact: true })).toHaveCount(0)
		await expect(search).toBeFocused()
		const settled = statuses.length
		assert.ok(settled > known && settled <= known + 4)
		await page.waitForTimeout(3_350)
		assert.equal(statuses.length, settled, 'ready directory stopped polling')
		await expect(search).toHaveValue(title)
		assert.equal(unrelatedStreams, 0)
		await page.screenshot({ path: join(evidence, 'directory-remote-completion.png') })

		await row.click()
		await expect(page).toHaveURL(new RegExp(`chat=${working}$`))
		await page.getByRole('button', { name: 'Latest turn', exact: true }).click()
		await expect(page.getByText(finishesAt, { exact: true }).last()).toBeInViewport()
		await expect.poll(async () => (await read()).unread).toBe(false)
		assert.equal((await read()).reply, result.reply)
	}
	assert.deepEqual(issues, [])
	console.log('PASS 10,000 records, independent run and directory search state', JSON.stringify({ engine, width, statusRequests: statuses, unrelatedStreams }))
} catch (error) {
	await page.screenshot({ path: join(evidence, 'directory-scale-failure.png') }).catch(() => {})
	throw error
} finally {
	await writeFile(mode, 'stop')
	await browser.close()
}
