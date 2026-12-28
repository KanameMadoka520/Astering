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

const expect = baseExpect.configure({ timeout: 12_000 })
const context = await browser.newContext({
	baseURL: base,
	locale: 'en',
	viewport: { width: 320, height: 640 },
	serviceWorkers: 'block',
	hasTouch: true,
	isMobile: engine !== 'firefox',
})
const page = await context.newPage()
const issues = []
const stages = []
const mode = process.env.ARONA_PRIVATE_MODE
assert.ok(mode?.endsWith('/peer/mode'))
page.setDefaultTimeout(12_000)
page.on('pageerror', (err) => issues.push(err.name))
const button = (where, name) => where.getByRole('button', { name, exact: true })
const launcher = button(page, 'Open Arona panel')
const panel = page.getByRole('dialog', { name: 'Arona panel', exact: true })
const editor = panel.locator('.ar-composer textarea')
const reader = panel.locator('.ar-viewport')
const stop = button(panel, 'Stop')
const steer = button(panel, 'Steer')
const prompt = 'Open the long keyboard survey.'
const instruction = 'Keep the alternate route in the survey.'
const draft = 'Retain this follow-up draft and its cursor after hiding the panel.'

await sameOrigin(context, issues)
await english(page, users[0].uid)
try {
	const headers = await login(context, users[0])
	await page.goto(base + '/', { waitUntil: 'domcontentloaded' })
	const form = page.locator('input[autocomplete=username]')
	await form.or(launcher).waitFor()
	if (await form.isVisible()) {
		await form.fill(users[0].username)
		await page.locator('#password').fill(users[0].password)
		await page.locator('button[type=submit]').click()
	}
	stages.push('signed into the application')
	await launcher.click()
	await editor.fill(prompt)
	const send = button(panel, 'Send')
	await expect(send).toBeEnabled()
	const [sent] = await Promise.all([
		page.waitForResponse(
			(response) => response.request().method() === 'POST' && response.url().endsWith('/messages'),
		),
		send.click(),
	])
	assert.equal(sent.status(), 201)
	const detail = new URL(sent.url()).pathname.replace(/\/messages$/, '')
	assert.ok(detail.startsWith(chats + '/'))
	const state = async () => {
		const response = await context.request.get(detail, { headers })
		assert.equal(response.status(), 200)
		return (await response.json()).turns.at(-1)
	}
	await expect(
		panel.getByText('The public keyboard survey is underway.', { exact: true }).last(),
	).toBeVisible()
	await expect(panel.getByText('End of the synthetic field survey.', { exact: true }).last()).toBeVisible()
	assert.equal((await state()).status, 'running')
	stages.push('long public reply streamed')

	await editor.fill(instruction)
	await page.evaluate(() => {
		const viewport = window.visualViewport
		Object.defineProperties(viewport, {
			height: { configurable: true, value: 360 },
			offsetTop: { configurable: true, value: 24 },
			pageTop: { configurable: true, value: 24 },
		})
		viewport.dispatchEvent(new Event('resize'))
	})
	const display = (target) =>
		target.evaluate((node) => {
			const bounds = node.getBoundingClientRect()
			return bounds.y >= 23 && bounds.bottom <= 385 && bounds.x >= 0 && bounds.right <= innerWidth + 1
		})
	await expect.poll(() => display(editor)).toBe(true)
	await expect.poll(() => display(panel)).toBe(true)
	await expect.poll(() => display(stop)).toBe(true)
	await expect.poll(() => display(steer)).toBe(true)
	assert.ok(await reader.evaluate((node) => node.clientHeight >= 130 && node.scrollHeight > 800))
	await page.screenshot({ path: join(evidence, 'dock-soft-keyboard-running.png') })
	stages.push('keyboard leaves composer, stop, steer and reading visible')

	await steer.click()
	await expect.poll(async () => (await state()).steering?.map((row) => row.message)).toEqual([instruction])
	await expect(editor).toHaveValue('')
	await editor.fill(draft)
	await editor.evaluate((input) => input.setSelectionRange(3, 10))
	const stable = await editor.elementHandle()
	await button(panel, 'Minimize').click()
	await expect(panel).toBeHidden()
	await expect(launcher).toBeFocused()
	assert.equal((await state()).status, 'running')
	await launcher.click()
	await expect(editor).toHaveValue(draft)
	assert.ok(
		await stable.evaluate((node) => node === document.querySelector('.ar-dock .ar-composer textarea')),
		'floating composer was replaced while minimized',
	)
	assert.deepEqual(await editor.evaluate((input) => [input.selectionStart, input.selectionEnd]), [3, 10])
	await stable.dispose()
	await expect.poll(() => display(stop)).toBe(true)
	stages.push('minimized and reopened during work')

	await stop.click()
	await expect.poll(async () => (await state()).status).toBe('stopped')
	await expect(stop).toBeHidden()
	await expect(editor).toHaveValue(draft)
	await expect(button(panel, 'Send')).toBeVisible()
	assert.equal((await state()).prompt, prompt)
	assert.deepEqual(issues, [])
	console.log(
		'PASS 320px dock and reduced visual viewport with real long SSE, steering, minimize, and stop',
		engine,
	)
} catch (error) {
	await page.screenshot({ path: join(evidence, 'dock-failure.png') }).catch(() => {})
	console.error('Dock stages reached:', stages)
	throw error
} finally {
	await writeFile(mode, 'release-dock')
	await browser.close()
}
