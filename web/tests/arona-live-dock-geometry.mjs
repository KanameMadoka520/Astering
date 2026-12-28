import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect as baseExpect } from '@playwright/test'
import { base, browser, chats, engine, english, evidence, login, sameOrigin, users } from './arona-flow-lab.mjs'

const expect = baseExpect.configure({ timeout: 12_000 })
const desktop = { width: 1440, height: 1000 }
const mobile = { width: 390, height: 844 }
const context = await browser.newContext({
	baseURL: base, locale: 'en', viewport: desktop, hasTouch: true, serviceWorkers: 'block',
})
const page = await context.newPage()
const mode = process.env.ARONA_PRIVATE_MODE
assert.ok(mode?.endsWith('/peer/mode'))
const issues = []
const phases = []
const writes = []
const button = (parent, name) => parent.getByRole('button', { name, exact: true })
const launcher = button(page, 'Open Arona panel')
const dock = page.getByRole('dialog', { name: 'Arona panel', exact: true })
const input = dock.locator('.ar-composer textarea')
const tape = dock.locator('.ar-viewport')
const minimize = button(dock, 'Minimize')
const field = page.locator('input[autocomplete=username]')
const geometryKey = 'astering-floating-arona-layout:v1'
const initialText = 'The public keyboard survey is underway.'
const lastText = 'End of the synthetic field survey.'
const draft = 'Keep the floating editor draft across long reply scrolling.'
const rect = (target) => target.evaluate((node) => {
	const { x, y, width, height } = node.getBoundingClientRect()
	return { x, y, width, height }
})
const panelRect = () => rect(dock)
const storedGeometry = () => page.evaluate((key) => JSON.parse(localStorage.getItem(key) ?? 'null'), geometryKey)
const scroll = () => tape.evaluate((node) => node.scrollTop)
const chooseSame = (current, original) =>
	['x', 'y', 'width', 'height'].every((side) => Math.abs(current[side] - original[side]) < 1)
page.on('pageerror', (err) => issues.push(err.name))
page.on('request', (request) => {
	if (request.method() !== 'POST') return
	const path = new URL(request.url()).pathname
	if (path.startsWith(chats + '/') && path.endsWith('/messages')) writes.push(request.postDataJSON().message)
})
page.setDefaultTimeout(13_000)

async function authenticate(user) {
	await field.or(launcher).first().waitFor()
	if (await field.isVisible()) {
		await field.fill(user.username)
		await page.locator('#password').fill(user.password)
		await page.locator('button[type=submit]').click()
	}
	await expect(launcher).toBeVisible()
}

async function desktopDrag(target, dx, dy) {
	const { x, y, width, height } = await rect(target)
	await page.mouse.move(x + width / 2, y + height / 2)
	await page.mouse.down()
	await page.mouse.move(x + width / 2 + dx, y + height / 2 + dy, { steps: 10 })
	await page.mouse.up()
}

async function swipe(cdp, x, from, to) {
	const point = (y) => [{ x: Math.round(x), y: Math.round(y), id: 1 }]
	await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: point(from) })
	for (let step = 1; step <= 16; step++) {
		const y = from + (to - from) * step / 16
		await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: point(y) })
	}
	await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
}

let cdp
try {
	await sameOrigin(context, issues)
	await english(page, users[0].uid)
	await english(page, users[1].uid)
	const headers = await login(context, users[0])
	await page.goto(base + '/drive')
	await authenticate(users[0])
	await launcher.click()
	await expect(dock).toBeVisible()
	const before = await panelRect()
	await desktopDrag(button(dock, 'Move panel'), -194, 34)
	const after = await panelRect()
	assert.ok(after.x < before.x - 150 && after.y > before.y + 20)
	await desktopDrag(button(dock, 'Resize panel · bottom-right'), 57, -43)
	const desktopSave = await panelRect()
	assert.ok(desktopSave.width > after.width + 40 && desktopSave.height < after.height - 30)
	assert.deepEqual(await storedGeometry(), desktopSave)
	phases.push('desktop pointer moved and resized, stored four geometry values')

	const prompt = 'Open the long keyboard survey.'
	await input.fill(prompt)
	const accepted = page.waitForResponse((response) =>
		response.request().method() === 'POST' && response.url().endsWith('/messages'))
	await button(dock, 'Send').click()
	const response = await accepted
	assert.equal(response.status(), 201)
	const detail = new URL(response.url()).pathname.replace(/\/messages$/, '')
	const chatRecord = async () => {
		const res = await context.request.get(detail, { headers })
		assert.equal(res.status(), 200)
		return res.json()
	}
	await expect(dock.getByText(lastText, { exact: true })).toBeVisible()
	await writeFile(mode, 'release-dock')
	await expect.poll(async () => (await chatRecord()).turns[0].status).toBe('completed')
	await page.setViewportSize(mobile)
	const mobileRect = { x: 0, y: 0, ...mobile }
	await expect.poll(async () => chooseSame(await panelRect(), mobileRect)).toBe(true)
	await expect(button(dock, 'Move panel')).toHaveCount(0)
	await expect(dock.getByRole('button', { name: /^Resize panel/ })).toHaveCount(0)
	await input.fill(draft)
	await input.evaluate((node) => node.setSelectionRange(10, 25))
	const editable = await input.elementHandle()
	assert.ok(editable)

	const top = await scroll()
	const reader = await rect(tape)
	const outer = await page.evaluate(() => window.scrollY)
	if (engine === 'chromium') {
		cdp = await context.newCDPSession(page)
		await swipe(cdp, 100, 19, 170)
		assert.equal(await scroll(), top)
		assert.ok(chooseSame(await panelRect(), mobileRect))
		await swipe(cdp, reader.x + reader.width / 2, reader.y + 115, reader.y + 420)
	} else {
		await page.mouse.move(reader.x + reader.width / 2, reader.y + 115)
		await page.mouse.wheel(0, -365)
	}
	await expect.poll(scroll).toBeLessThan(top - 100)
	await tape.evaluate((node) => new Promise((resolve) => {
		let position = node.scrollTop
		let still = 0
		function wait() {
			const next = node.scrollTop
			still = Math.abs(next - position) < 0.1 ? still + 1 : 0
			position = next
			if (still >= 6) resolve()
			else requestAnimationFrame(wait)
		}
		requestAnimationFrame(wait)
	}))
	assert.ok(chooseSame(await panelRect(), mobileRect))
	assert.equal(await page.evaluate(() => window.scrollY), outer)
	await expect(input).toHaveValue(draft)
	phases.push('narrow header stayed fixed and only the message reader scrolled')

	if (engine === 'chromium') {
		await minimize.tap()
		await expect(dock).toBeHidden()
		const launch = await rect(launcher)
		const x = launch.x + launch.width / 2
		const from = launch.y + launch.height / 2
		const shift = from < 250 ? 110 : -110
		await swipe(cdp, x, from, from + shift)
		await expect(dock).toBeHidden()
		await expect.poll(async () => Math.abs((await rect(launcher)).y - launch.y)).toBeGreaterThan(55)
		phases.push('minimized launcher moved with touch while the panel stayed closed')
		// Give the drag and the next tap separate gesture windows. Chromium can
		// suppress the compatibility click during double-tap detection.
		await page.waitForTimeout(500)
		await launcher.tap()
	} else {
		await minimize.click()
		await expect(dock).toBeHidden()
		await launcher.click()
	}
	await expect(input).toHaveValue(draft)
	assert.ok(await input.evaluate((node, before) => node === before, editable))
	assert.deepEqual(await input.evaluate((node) => [node.selectionStart, node.selectionEnd]), [10, 25])
	await editable.dispose()
	await expect.poll(scroll).toBeLessThan(top - 100)
	await page.screenshot({ path: join(evidence, 'dock-geometry-mobile-390.png') })
	phases.push('minimize retained text, selection and reading offset')

	await input.fill('')
	await page.reload()
	await authenticate(users[0])
	await launcher.click()
	await expect.poll(async () => chooseSame(await panelRect(), mobileRect)).toBe(true)
	assert.deepEqual(await storedGeometry(), desktopSave)
	await expect(dock.getByText(initialText, { exact: true })).toBeVisible()
	await expect(input).toHaveValue('')
	await page.setViewportSize(desktop)
	await expect.poll(async () => chooseSame(await panelRect(), desktopSave)).toBe(true)
	assert.deepEqual(writes, [prompt])
	assert.equal((await chatRecord()).turns.length, 1)
	await page.screenshot({ path: join(evidence, 'dock-geometry-desktop-restored.png') })
	phases.push('reloading narrow and widening restored the saved desktop geometry and one existing reply')

	await input.fill('This unsent draft belongs to the first account only.')
	await minimize.click()
	await button(page, 'Account and display').click()
	await button(page.getByRole('dialog', { name: 'Account and display', exact: true }), 'Sign out').click()
	await expect(field).toBeVisible()
	await authenticate(users[1])
	await launcher.click()
	await expect(input).toHaveValue('')
	await expect(dock.getByText(initialText, { exact: true })).toHaveCount(0)
	const allowedFields = Object.keys(await storedGeometry()).sort()
	assert.deepEqual(allowedFields, ['height', 'width', 'x', 'y'])
	assert.deepEqual(issues, [])
	console.log('PASS desktop geometry survives a 390px reload, chat scrolling stays inside the panel, and drafts stay with the original account', engine)
} catch (error) {
	console.error('Completed dock geometry stages:', phases)
	await page.screenshot({ path: join(evidence, 'dock-geometry-failure.png') }).catch(() => {})
	throw error
} finally {
	await cdp?.detach()
	await writeFile(mode, 'release-dock')
	await browser.close()
}
