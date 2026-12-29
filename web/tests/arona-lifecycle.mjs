import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect as baseExpect } from '@playwright/test'
import { base, browser, chats, english, evidence, login, sameOrigin, users } from './arona-flow-lab.mjs'
import { installCounters } from './arona-lifecycle-metrics.mjs'
import { exposePrototypes } from './arona-lifecycle-probes.mjs'

const expect = baseExpect.configure({ timeout: 10_000 })
const width = Number(process.env.ARONA_LIFECYCLE_WIDTH)
const cycles = Number(process.env.ARONA_LIFECYCLE_CYCLES)
const checkSettings = process.env.ARONA_LIFECYCLE_SHARING_FOCUS === '1'
const inspectObjects = process.env.ARONA_LIFECYCLE_OBJECTS === '1'
const isolated = process.env.ARONA_LIFECYCLE_ISOLATED === '1'
assert.ok([390, 1440].includes(width) && [2, 100, 120, 360].includes(cycles))
const period = cycles === 2 ? 1 : 20
const interval = cycles === 360 || cycles === 120 ? cycles / 3 : 0
const mode = process.env.ARONA_LIFECYCLE_MODE
assert.ok(mode?.endsWith('/peer/mode'))
const context = await browser.newContext({
	baseURL: base,
	locale: 'en',
	viewport: { width, height: 900 },
	reducedMotion: 'reduce',
	hasTouch: width < 500,
	isMobile: width < 500,
	serviceWorkers: 'block',
})
const page = await context.newPage()
const errors = []
const samples = []
const durations = []
const assured = {
	draftTransfers: 0,
	minimizerFocus: 0,
	settingsFocus: 0,
	backgroundCompletions: 0,
	switchedDuringRun: 0,
	isolatedLogins: 0,
}
const button = (where, name) => where.getByRole('button', { name, exact: true })
const dialog = (name) => page.getByRole('dialog', { name, exact: true })
const launcher = button(page, 'Open Arona panel')
const panel = dialog('Arona panel')
const full = page.locator('.ar-app.ar-page')
const input = (scope) => scope.locator('.ar-composer textarea')
const username = page.locator('input[autocomplete=username]')
const account = dialog('Account and display')
const testCard = page.locator('[data-arona-connection=arona-lifecycle]')
const chatURL = (id) => base + '/ai?chat=' + id
const root = base + '/'
const captions = { start: 'The lifecycle reply has started.', end: 'The lifecycle reply is complete.' }
page.setDefaultTimeout(10_000)
page.on('pageerror', (error) => {
	if (!errors.includes(error.name)) errors.push(error.name)
})
if (isolated) {
	// The runner's private network has only one loopback origin. Leave the HTTP cache enabled.
	page.on('request', (request) => {
		const url = new URL(request.url())
		if (url.origin !== base && !['data:', 'blob:'].includes(url.protocol)) errors.push('external request')
	})
} else await sameOrigin(context, errors)
if (inspectObjects) await exposePrototypes(page, base)
for (const user of users) await english(page, user.uid)
const metrics = await installCounters(
	page,
	browser,
	context,
	base,
	chats,
	process.env.ARONA_LIFECYCLE_ALLOCATIONS === '1',
	inspectObjects,
	process.env.ARONA_LIFECYCLE_PROCESSES === '1',
)
const measureStart = performance.now()
let phase = 'initial setup'
let index = 0

async function signIn(who) {
	await username.fill(users[who].username)
	await page.locator('#password').fill(users[who].password)
	await page.locator('button[type=submit]').click()
	await expect(username).toBeHidden()
	await expect(launcher).toBeVisible()
	await expect.poll(() => metrics.active().sockets).toBe(1)
}

async function openAccount(inChat) {
	if (width === 390 && inChat) {
		await button(full, 'Conversation history').click()
		await button(dialog('History'), 'Open Astering menu').click()
		await button(dialog('Navigation'), 'Account and display').click()
	} else await button(page, 'Account and display').click()
	await expect(account).toBeVisible()
}

async function pick(chat, privateRecords = []) {
	await launcher.click()
	await expect(panel).toBeVisible()
	await button(panel, 'Conversation history').click()
	const history = dialog('History')
	await expect(history).toBeVisible()
	for (const other of privateRecords)
		await expect(history.getByText(other.title, { exact: true })).toHaveCount(0)
	await history.getByText(chat.title, { exact: true }).click()
	await expect(input(panel)).toBeVisible()
}

async function minimize() {
	await button(panel, 'Minimize').click()
	await expect(panel).toBeHidden()
	await expect(launcher).toBeFocused()
	assured.minimizerFocus++
}

async function call(path, headers, data) {
	const response = data
		? await context.request.post(path, { headers, data })
		: await context.request.get(path, { headers })
	assert.equal(response.status(), data ? 201 : 200)
	const json = await response.json()
	await response.dispose()
	return json
}

async function status(chat, headers) {
	const result = await call(chats + '/' + chat.id, headers)
	return result.turns?.at(-1)?.status
}

async function start(chat, checkpoint) {
	const total = metrics.totals.streams
	await input(full).fill('Stream lifecycle checkpoint ' + checkpoint + '.')
	const response = page.waitForResponse(
		(response) =>
			response.request().method() === 'POST' && response.url() === base + chats + '/' + chat.id + '/messages',
	)
	await button(full, 'Send').click()
	assert.equal((await response).status(), 201)
	await expect(full.getByText(captions.start, { exact: true }).last()).toBeVisible()
	await expect.poll(() => metrics.active().streams).toBe(1)
	assert.equal(metrics.totals.streams, total + 1)
	return total + 1
}

async function modelSettings(checkForms) {
	await openAccount(true)
	await button(account, 'Models & sharing').click()
	await expect(page).toHaveURL(base + '/user/settings/ai')
	await expect(full).toHaveCount(0)
	const edit = testCard.locator('[data-edit]')
	await edit.click()
	const editor = page.locator('dialog[open].ar-ui-dialog')
	await expect(editor.locator('[name=api_key]')).toBeEmpty()
	let keptDraftFocus
	if (checkForms) {
		const name = editor.locator('[name=name]')
		const changed = 'Keep draft if I cancel this dismissal'
		await name.fill(changed)
		page.once('dialog', (confirmation) => confirmation.dismiss())
		await page.keyboard.press('Escape')
		await expect(name).toHaveValue(changed)
		await expect(name).toBeFocused()
		if (checkSettings) {
			const keep = editor.locator('[data-keep-connection]')
			await keep.click()
			const confirm = editor.locator('[data-confirm-keep]')
			await expect(confirm).toBeVisible()
			await page.keyboard.press('Escape')
			await expect(confirm).toBeHidden()
			await expect(name).toHaveValue(changed)
			keptDraftFocus = await keep.evaluate((control) => control === document.activeElement)
			console.log('model draft confirmation returns focus', keptDraftFocus)
		}
		page.once('dialog', (confirmation) => confirmation.accept())
	}
	await page.keyboard.press('Escape')
	await expect(editor).toHaveCount(0)
	await expect(edit).toBeFocused()
	assured.settingsFocus++
	if (checkForms) {
		const neighbors = [
			[testCard.locator('[data-test-connection]'), 'Test connection'],
			[testCard.locator('[data-remove]'), 'Delete connection'],
		]
		for (const [trigger, name] of neighbors) {
			await trigger.click()
			await expect(dialog(name)).toBeVisible()
			await page.keyboard.press('Escape')
			await expect(dialog(name)).toBeHidden()
			await expect(trigger).toBeFocused()
		}
		if (checkSettings) {
			await sharingFocus()
			assert.equal(keptDraftFocus, true, 'Closing the review keeps focus on its trigger')
		}
	}
}

async function sharingFocus() {
	const trigger = testCard.locator('[data-share]')
	await trigger.click()
	const sharing = dialog('Share connection · Lifecycle model')
	const search = sharing.getByRole('searchbox')
	await search.fill(users[1].username)
	const recipient = sharing.getByRole('checkbox', { name: new RegExp('@' + users[1].username + '$') })
	await recipient.check()
	await sharing.locator('[data-review-share]').click()
	await expect(sharing.locator('[data-confirm-share]')).toBeVisible()
	await page.keyboard.press('Escape')
	await expect(recipient).toBeChecked()
	await expect(sharing.locator('[data-confirm-share]')).toBeHidden()
	await page.keyboard.press('Escape')
	await expect(sharing).toHaveCount(0)
	await expect(trigger).toBeFocused()
	console.log('model sharing returns focus after refreshing the connection list')
	await expect(trigger).toContainText('· 0')
}

async function stable(checkpoint, stage) {
	await expect.poll(() => metrics.active().opening).toBe(0)
	await expect(panel).toBeHidden()
	await expect(full).toHaveCount(0)
	await page.waitForTimeout(stage === 'checkpoint' ? 1000 : 32_000)
	const record = await metrics.snapshot(checkpoint, stage)
	samples.push(record)
	assert.equal(record.pages, 1)
	assert.equal(record.app.openPanels, 0)
	assert.ok(record.app.panels <= 1)
	assert.equal(record.app.fullPages, 0)
	assert.equal(record.app.settingEditors, 0)
	assert.equal(record.network.active.streams, 0)
	assert.equal(record.network.active.sockets, 1)
	console.log('sample', JSON.stringify(record))
}

try {
	const accounts = []
	for (let owner = 0; owner < users.length; owner++) {
		const headers = await login(context, users[owner])
		const records = []
		for (const suffix of ['Harbor', 'Ridge']) {
			const { id, title } = await call(chats, headers, { title: ['Indigo ', 'Copper '][owner] + suffix })
			records.push({ id, title })
		}
		accounts.push({ headers, records, drafts: ['', ''] })
	}
	for (const account of accounts) {
		const other = accounts.find((record) => record !== account)
		for (const chat of account.records) {
			const denied = await context.request.get(chats + '/' + chat.id, { headers: other.headers })
			assert.ok([403, 404].includes(denied.status()))
			await denied.dispose()
		}
	}
	await context.clearCookies()
	await page.goto(base + '/login', { waitUntil: 'domcontentloaded' })
	await signIn(0)
	const documentStart = await page.evaluate(() => performance.timeOrigin)
	const warmups = cycles === 2 ? 1 : 5
	let owner = 0
	for (index = -warmups + 1; index <= cycles; index++) {
		const startedAt = performance.now()
		const current = accounts[owner]
		const slot = Math.abs(index) % 2
		const chat = current.records[slot]
		const checkpoint = index > 0 && index % period === 0
		const leaveRunning = checkpoint && (index / period) % 2 === 0

		phase = 'select the private chat from the floating directory'
		await expect(page).toHaveURL(root)
		await pick(chat)
		await expect(input(panel)).toHaveValue(current.drafts[slot])
		const draft = 'Keep the typed notes for the current conversation, revision ' + index + '.'
		await input(panel).fill(draft)
		await minimize()
		await launcher.click()
		await expect(input(panel)).toHaveValue(draft)
		await button(panel, 'Open full page').click()
		await expect(page).toHaveURL(chatURL(chat.id))
		await expect(panel).toBeHidden()
		await expect(input(full)).toHaveValue(draft)
		assured.draftTransfers++
		current.drafts[slot] = draft

		phase = 'verify the real active connection during settings and return'
		let stream = 0
		if (checkpoint) {
			stream = await start(chat, index)
			await input(full).fill(draft)
		} else assert.equal(metrics.active().opening, 0)
		await modelSettings(index === 0)
		if (checkpoint) {
			assert.equal(metrics.active().streams, 1)
			assert.equal(metrics.totals.streams, stream)
			if (!leaveRunning) {
				await writeFile(mode, 'release-' + index)
				await expect.poll(() => status(chat, current.headers)).toBe('completed')
				await expect.poll(() => metrics.active().opening).toBe(0)
				assured.backgroundCompletions++
			}
		}
		await page.goBack()
		await expect(page).toHaveURL(chatURL(chat.id))
		await expect(input(full)).toHaveValue(draft)
		if (checkpoint && !leaveRunning)
			await expect(full.getByText(captions.end, { exact: true }).last()).toBeVisible()
		if (leaveRunning) {
			assert.equal(metrics.active().streams, 1)
			assert.equal(metrics.totals.streams, stream)
		}
		await page.goBack()
		await expect(page).toHaveURL(root)
		await expect(launcher).toBeVisible()
		if (index > 0) durations.push(performance.now() - startedAt)

		if (checkpoint) {
			phase = 'sign out and verify the next account in the same document'
			await openAccount(false)
			await button(account, 'Sign out').click()
			await expect(username).toBeVisible()
			await expect.poll(() => metrics.active().opening).toBe(0)
			await expect.poll(() => metrics.active().sockets).toBe(0)
			await expect(page.locator('.ar-dock, .ar-app.ar-page, dialog[open].ar-ui-dialog')).toHaveCount(0)
			if (leaveRunning) {
				assert.equal(metrics.totals.streams, stream)
				await writeFile(mode, 'release-' + index)
			}
			current.drafts.fill('')
			owner = 1 - owner
			await signIn(owner)
			assert.equal(await page.evaluate(() => performance.timeOrigin), documentStart)
			const next = accounts[owner]
			await pick(next.records[0], current.records)
			await expect(input(panel)).toHaveValue('')
			await minimize()
			assured.isolatedLogins++
			if (leaveRunning) {
				await expect.poll(() => status(chat, current.headers)).toBe('interrupted')
				const reply = (await call(chats + '/' + chat.id, current.headers)).turns.at(-1)?.result?.reply ?? ''
				assert.ok(!reply.includes(captions.end))
				assured.switchedDuringRun++
			}
		}
		if (index === 0 || checkpoint) await stable(index, 'checkpoint')
		if (interval && index % interval === 0 && index >= 0) {
			phase = 'wait across the same route-cache interval at each memory boundary'
			assert.equal(owner, 0)
			// Use the chat without model turns so the visible history is the same at every boundary.
			await pick(accounts[owner].records[1])
			await minimize()
			await stable(index, 'settled')
		}
	}
	phase = 'wait for route cache retention to expire'
	if (cycles === 100) await stable(cycles, 'settled')
	if (process.env.ARONA_LIFECYCLE_PRESSURE === '1') {
		phase = 'measure again after explicit browser memory pressure'
		await metrics.pressure()
		await stable(cycles, 'pressure')
	}
	assert.deepEqual(errors, [])
	assert.equal(metrics.totals.documents, 1)
	assert.equal(metrics.totals.streamResponses, cycles / period)
	assert.equal(metrics.totals.streams, cycles / period)
	assert.equal(metrics.totals.sends, cycles / period)
	assert.equal(metrics.totals.settingsWrites, 0)
	assert.equal(metrics.totals.shareWrites, 0)
	assert.equal(metrics.totals.peakStreams, 1)
	assert.ok(metrics.totals.streamChunks >= cycles / period)
	assert.ok(metrics.totals.peakSockets <= 1)
	assert.equal(assured.isolatedLogins, cycles / period)
	assert.equal(assured.backgroundCompletions + assured.switchedDuringRun, cycles / period)
	assert.ok(metrics.totals.socketFrames >= assured.isolatedLogins + 1)
	assert.equal(assured.draftTransfers, cycles + warmups)
	const ascending = durations.sort((a, b) => a - b)
	const percentile = (fraction) => Math.round(ascending[Math.ceil(ascending.length * fraction) - 1] * 10) / 10
	const summary = {
		version: browser.version(),
		width,
		cycles,
		warmups,
		assured,
		runElapsedSeconds: Math.round((performance.now() - measureStart) / 1000),
		cycleElapsedMs: { p50: percentile(0.5), p95: percentile(0.95), max: percentile(1) },
		samples,
	}
	await writeFile(join(evidence, 'metrics.json'), JSON.stringify(summary, null, 2) + '\n')
	console.log('PASS lifecycle', JSON.stringify({ ...summary, samples: undefined }))
} catch (error) {
	console.error('Lifecycle failure at cycle', index, phase)
	await writeFile(join(evidence, 'partial-metrics.json'), JSON.stringify(samples, null, 2))
	await page.screenshot({ path: join(evidence, 'failure.png') }).catch(() => {})
	throw error
} finally {
	await writeFile(mode, 'stop')
	await browser.close()
}
