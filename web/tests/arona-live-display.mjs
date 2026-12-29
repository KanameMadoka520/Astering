import assert from 'node:assert/strict'
import { join } from 'node:path'
import { expect as baseExpect } from '@playwright/test'
import { base, browser, english, evidence, sameOrigin, users } from './arona-flow-lab.mjs'

const expect = baseExpect.configure({ timeout: 12_000 })
const storagePrefix = 'arona-display:v1:'
const selections = { showIntermediate: false, expandReasoning: true, expandToolDetails: true }
const user = users[0]

function fields(dialog) {
	return {
		interim: dialog.getByRole('checkbox', { name: 'Show intermediate replies', exact: true }),
		timing: dialog.getByRole('checkbox', { name: 'Expand timing and usage per round', exact: true }),
		tools: dialog.getByRole('checkbox', { name: 'Expand tool receipt previews', exact: true }),
	}
}

async function open(page) {
	await page.locator('.ar-profile').click()
	await page.locator('.ar-config[open] [data-scenarios]').click()
	const dialog = page.getByRole('dialog', { name: 'Scenarios and preferences', exact: true })
	await dialog.locator('[data-display] summary').click()
	return dialog
}

async function stored(page) {
	return page.evaluate(
		(prefix) =>
			Object.keys(localStorage)
				.filter((key) => key.startsWith(prefix))
				.map((key) => JSON.parse(localStorage.getItem(key))),
		storagePrefix,
	)
}

async function enter(page, url, answer, issues) {
	page.on('pageerror', (error) => issues.push(error.name))
	await english(page, user.uid)
	await page.goto(url)
	const form = page.locator('input[autocomplete=username]')
	const reply = page.getByText(answer, { exact: true })
	await form.or(reply).first().waitFor()
	if (await form.isVisible()) {
		await form.fill(user.username)
		await page.locator('#password').fill(user.password)
		await page.locator('button[type=submit]').click()
	}
	await expect(reply).toBeVisible()
}

async function check(page, answer, cards, opened) {
	const root = page.locator('.ar-phases')
	await expect(root.locator('[data-intermediate]')).toHaveCount(opened ? 0 : 3)
	const fold = root.locator('.phase').nth(1).locator('details')
	const usage = fold.filter({ has: page.locator('summary').filter({ hasText: /^Round 2 ·/ }) })
	const receipts = fold.filter({ has: page.locator('summary').filter({ hasText: /^get_task · Completed/ }) })
	await expect(usage).toHaveCount(1)
	await expect(receipts).toHaveCount(2)
	await expect(usage.locator('small').filter({ hasText: /^Input \/ output · 490 \/ 26/ })).toHaveCount(
		opened ? 1 : 0,
	)
	await expect(receipts.locator('pre')).toHaveCount(opened ? 2 : 0)
	if (opened)
		for (const [index, title] of cards.entries()) await expect(receipts.nth(index)).toContainText(title)
	await expect(page.getByText(answer, { exact: true })).toHaveCount(1)
}

export async function verifyDisplayPreferences(page, { answer, cards, issues, viewport, isMobile }) {
	const url = page.url()
	const tab = await page.context().newPage()
	const otherDevice = await browser.newContext({
		baseURL: base,
		locale: 'en',
		viewport,
		isMobile,
		hasTouch: isMobile,
		serviceWorkers: 'block',
	})
	try {
		await sameOrigin(otherDevice, issues)
		await otherDevice.routeWebSocket(
			(address) => address.host !== new URL(base).host,
			(ws) => {
				issues.push('external WebSocket')
				return ws.close()
			},
		)
		await enter(tab, url, answer, issues)
		await check(tab, answer, cards, false)
		await check(page, answer, cards, false)
		assert.deepEqual(await stored(page), [])

		const dialog = await open(page)
		const { interim, timing, tools } = fields(dialog)
		await expect(interim).toBeChecked()
		await expect(timing).not.toBeChecked()
		await expect(tools).not.toBeChecked()
		await interim.uncheck()
		await timing.check()
		await tools.check()
		await expect(dialog).toBeVisible()
		await check(page, answer, cards, true)
		await check(tab, answer, cards, true)
		assert.deepEqual(await stored(page), [selections])
		await page.keyboard.press('Escape')
		await expect(dialog).toHaveCount(0)
		await page.screenshot({ path: join(evidence, 'display-active-public-receipts.png') })

		const secondDevice = await otherDevice.newPage()
		await enter(secondDevice, url, answer, issues)
		assert.deepEqual(await stored(secondDevice), [])
		await check(secondDevice, answer, cards, false)
		await page.reload()
		await check(page, answer, cards, true)
		const reopened = await open(page)
		const restored = fields(reopened)
		await expect(restored.interim).not.toBeChecked()
		await expect(restored.timing).toBeChecked()
		await expect(restored.tools).toBeChecked()
		await reopened.getByRole('button', { name: 'Reset display', exact: true }).click()
		await expect(restored.interim).toBeChecked()
		await expect(restored.timing).not.toBeChecked()
		await expect(restored.tools).not.toBeChecked()
		await check(page, answer, cards, false)
		await check(tab, answer, cards, false)
		await check(secondDevice, answer, cards, false)
		assert.deepEqual(await stored(page), [])
		await page.keyboard.press('Escape')
		await expect(dialog).toHaveCount(0)
		await page.reload()
		await check(page, answer, cards, false)
		console.log('PASS immediate display settings, cold reload, live tab sync, separate device and reset')
	} finally {
		await otherDevice.close()
		await tab.close()
	}
}
