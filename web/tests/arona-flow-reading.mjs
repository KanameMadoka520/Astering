import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { chromium, firefox, webkit, expect } from '@playwright/test'

const { base, users, evidence, engine } = JSON.parse(await readFile('/dev/stdin', 'utf8'))
assert.match(base, /^http:\/\/127\.0\.0\.1:\d+$/)
const browser = await { chromium, firefox, webkit }[engine].launch({
	executablePath: process.env.BROWSER_PATH,
})
const api = '/api/v2'
const chats = `${api}/ai/conversations`

async function login(context, user) {
	const result = await context.request.post(api + '/login', {
		data: { username: user.username, password: user.password },
	})
	assert.equal(result.status(), 200)
	const { token } = await result.json()
	return { Authorization: `Bearer ${token}` }
}

async function journey(width, user, otherUser) {
	const height = width < 760 ? 844 : 900
	const context = await browser.newContext({ baseURL: base, viewport: { width, height }, locale: 'en' })
	const outsider = await browser.newContext({ baseURL: base })
	const page = await context.newPage()
	const problems = []
	page.on('pageerror', (error) => problems.push(error.name))
	await page.addInitScript((uid) => {
		for (const suffix of ['auto', 'zh-CN', 'en'])
			localStorage.setItem(`astering.ui.person.${uid}.lang.${suffix}`, 'en')
	}, user.uid)
	await context.route('**/*', (route) => {
		const url = new URL(route.request().url())
		if (url.origin === base || ['data:', 'blob:'].includes(url.protocol)) return route.fallback()
		problems.push('external request')
		return route.abort()
	})
	const path = `${chats}/${user.conversation}`
	try {
		const headers = await login(context, user)
		const otherHeaders = await login(outsider, otherUser)
		const connection = await context.request.post(api + '/ai/settings', {
			headers,
			data: {
				assistant: 'fixture',
				connections: [
					{
						id: 'fixture',
						name: 'Local fixture',
						kind: 'chat',
						protocol: 'openai-chat',
						base_url: 'https://127.0.0.1:1/v1',
						model: 'fixture',
						input_types: ['text'],
					},
				],
			},
		})
		assert.equal(connection.status(), 200)
		const other = await context.request.post(chats, { headers, data: { title: 'Another conversation' } })
		assert.equal(other.status(), 201)
		const otherID = (await other.json()).id
		const snapshot = async () => {
			const response = await context.request.get(path, { headers })
			assert.equal(response.status(), 200)
			return response.json()
		}
		const original = await snapshot()
		assert.equal(original.unread, true)
		assert.ok(original.latest_reply_id)
		const denied = await outsider.request.post(`${path}/read`, {
			headers: otherHeaders,
			data: { through_reply_id: original.latest_reply_id },
		})
		assert.ok([403, 404].includes(denied.status()))
		const stale = await context.request.post(`${path}/read`, {
			headers,
			data: { through_reply_id: original.latest_reply_id.replace(/:.+$/, ':old-synthetic-receipt') },
		})
		assert.equal(stale.status(), 409)
		assert.equal((await snapshot()).unread, true)
		const attempts = []
		await page.route(`${base}${path}/read`, async (route) => {
			attempts.push(route.request().postDataJSON().through_reply_id)
			if (attempts.length === 1) return route.fulfill({ status: 503, json: { message: 'Synthetic outage' } })
			return route.continue()
		})
		await page.goto(`${base}/ai?chat=${otherID}`, { waitUntil: 'domcontentloaded' })
		const loginForm = page.locator('input[autocomplete=username]')
		await loginForm.or(page.locator('.ar-composer textarea')).waitFor()
		if (await loginForm.isVisible()) {
			await loginForm.fill(user.username)
			await page.locator('#password').fill(user.password)
			await page.locator('button[type=submit]').click()
		}
		const composer = page.getByRole('textbox', { name: 'Message Arona' })
		await composer.fill('Draft in the other conversation')
		const find = async (id) => {
			if (width < 760) await page.getByRole('button', { name: 'Conversation history' }).click()
			return page.locator(`.ar-entry a[href*="${id}"]:visible`)
		}
		const link = await find(user.conversation)
		await expect(link.locator('..')).toContainText('Unread')
		assert.equal((await snapshot()).unread, true)
		let hardReloads = 0
		page.on('request', (request) => {
			if (request.isNavigationRequest() && request.frame() === page.mainFrame()) hardReloads++
		})
		await link.click()
		await page.locator('.ar-title').click()
		const dialog = page.locator('.ar-modal[open]')
		await expect(dialog).toBeVisible()
		const reply = page.getByText('The synthetic survey is complete.', { exact: true })
		await expect(reply).toHaveCount(1)
		// Visibility of the underlying DOM must not count as having read it.
		await page.waitForTimeout(1000)
		assert.deepEqual(attempts, [])
		assert.equal((await snapshot()).unread, true)
		await page.keyboard.press('Escape')
		const retry = page.getByRole('button', { name: 'Retry marking as read' })
		await expect(retry).toBeVisible({ timeout: 8500 })
		assert.equal((await snapshot()).unread, true)
		await retry.click()
		await expect.poll(async () => (await snapshot()).unread).toBe(false)
		assert.deepEqual(attempts, [original.latest_reply_id, original.latest_reply_id])
		await expect(retry).toHaveCount(0)
		await expect(page.locator('[data-intermediate]')).toContainText('Inspecting the survey markers.')
		await page.locator('.ar-execution > summary').click()
		await expect(page.locator('.ar-tape')).not.toContainText('Hidden fixture reasoning')
		const summaryGroup = page.locator('details[data-checkpoint]').filter({ hasText: 'Context summaries' })
		await summaryGroup.locator(':scope > summary').click()
		const summaries = summaryGroup.locator('details > summary')
		await summaries.first().click()
		await expect(summaryGroup.getByText('Estimated context · 48 → 12 tokens')).toBeVisible()
		await expect(summaryGroup.getByText('Summary input / output · 0 / 4')).toBeVisible()
		await expect(summaryGroup.getByText('Public fixture summary.')).toBeVisible()
		await summaries.last().click()
		await expect(summaryGroup.getByText('Estimated context · 48 → — tokens')).toBeVisible()
		await expect(
			summaryGroup.getByText('History was preserved. This summary was not applied.', {
				exact: false,
			}),
		).toBeVisible()
		await (await find(otherID)).click()
		await expect(composer).toHaveValue('Draft in the other conversation')
		await page.goBack()
		await expect(reply).toBeVisible()
		await expect(composer).toHaveValue('')
		assert.equal(hardReloads, 0)

		if (width < 760) {
			const draft = Array.from({ length: 14 }, (_, n) => `${n + 1} Preserve the unsent draft.`).join('\n')
			await composer.fill(draft)
			const element = await composer.elementHandle()
			await page.evaluate(() => {
				const vv = window.visualViewport
				let size = { height: 360, offsetTop: 36 }
				Object.defineProperties(vv, {
					height: { configurable: true, get: () => size.height },
					offsetTop: { configurable: true, get: () => size.offsetTop },
				})
				window.surveyResize = (height, offsetTop) => {
					size = { height, offsetTop }
					vv.dispatchEvent(new Event('resize'))
				}
				window.surveyResize(360, 36)
			})
			const measure = () =>
				page.evaluate(() => {
					const box = document.querySelector('.ar-composer').getBoundingClientRect()
					const reader = document.querySelector('.ar-viewport').getBoundingClientRect()
					const header = document.querySelector('.ar-bar').getBoundingClientRect()
					return { bottom: box.bottom, reader: reader.height, top: header.top, layout: innerHeight }
				})
			await expect.poll(async () => (await measure()).bottom).toBeLessThanOrEqual(397)
			const shown = await measure()
			await page.screenshot({ path: join(evidence, 'visual-viewport.png') })
			assert.ok(shown.reader > 170 && shown.top >= 36 && shown.layout === height, JSON.stringify(shown))
			console.log('Keyboard viewport', shown)
			assert.equal(
				await element.evaluate((node) => node === document.querySelector('.ar-composer textarea')),
				true,
			)
			await page.evaluate((height) => window.surveyResize(height, 0), height)
			await expect.poll(async () => (await measure()).reader).toBeGreaterThan(500)
			await expect(composer).toHaveValue(draft)
		}
		let release = () => {}
		let waiting = false
		const held = new Promise((resolve) => (release = resolve))
		await page.route(`${base}${path}/messages`, async (route) => {
			waiting = true
			await held
			return route.continue()
		})
		try {
			await composer.fill('A new request for the isolated fixture.')
			await page.getByRole('button', { name: 'Send', exact: true }).click()
			await expect.poll(() => waiting).toBe(true)
			await (await find(otherID)).click()
			await expect(composer).toHaveValue('Draft in the other conversation')
			release()
			await expect.poll(async () => (await snapshot()).turns.at(-1)?.status).toBe('failed')
			const failure = await snapshot()
			assert.ok(failure.unread && failure.latest_reply_id !== original.latest_reply_id)
			const returnLink = await find(user.conversation)
			await expect(returnLink.locator('..')).toContainText('Unread')
			assert.equal((await snapshot()).unread, true)
			await returnLink.click()
			await expect.poll(async () => (await snapshot()).unread).toBe(false)
			assert.equal(attempts.at(-1), failure.latest_reply_id)
			assert.equal(hardReloads, 0)
		} finally {
			release()
		}
		const beforeCompact = await snapshot()
		const profile = page.getByRole('button', { name: 'Choose profile and model' })
		const settings = page.getByRole('dialog', { name: 'Profile and model' })
		await profile.click()
		await settings.getByText('Compact conversation', { exact: true }).click()
		await settings.getByRole('button', { name: 'Start summary' }).click()
		await expect.poll(async () => Boolean((await snapshot()).compact_error)).toBe(true)
		await profile.click()
		await expect(
			settings.getByText('The last summary failed. Existing records are preserved.', {
				exact: false,
			}),
		).toBeVisible()
		await page.keyboard.press('Escape')
		const afterCompact = await snapshot()
		assert.deepEqual(afterCompact.compactions, beforeCompact.compactions)
		assert.deepEqual(
			afterCompact.turns.map((turn) => turn.id),
			beforeCompact.turns.map((turn) => turn.id),
		)
		assert.equal(afterCompact.latest_reply_id, beforeCompact.latest_reply_id)
		await expect(reply).toBeVisible()
		console.log('PASS summary preserves reported zero and manual failure preserves history', width)
		assert.deepEqual(problems, [])
		console.log(
			'PASS unread visibility, cross-account and stale receipt refusal, retry, and SPA drafts',
			width,
		)
		console.log('PASS new background failure becomes unread until opened', width)
		if (width < 760) console.log('PASS visual viewport shrank with the layout viewport unchanged', width)
	} finally {
		await context.close()
		await outsider.close()
	}
}

try {
	await journey(1440, users[0], users[2])
	await journey(390, users[1], users[2])
} finally {
	await browser.close()
}
