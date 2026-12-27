import { chromium, expect as baseExpect } from '@playwright/test'
import { randomBytes } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync } from 'node:fs'
import assert from 'node:assert/strict'
const { LAB_ORIGIN: base } = process.env
assert.ok(process.env.DATABASE_URL?.endsWith('/candidate') && /^http:\/\/127\.0\.0\.1:\d+$/.test(base))
const expect = baseExpect.configure({ timeout: 10000 })
const login = {
	username: 'profile' + randomBytes(5).toString('hex'),
	password: randomBytes(20).toString('hex'),
}
const out = process.env.SEARCH_EVIDENCE ?? mkdtempSync('/tmp/astering-launch-')
mkdirSync(out, { recursive: true })
execFileSync('python3', ['-B', '../tools/rewrite/settings/fixture.py'], { input: JSON.stringify(login) })
const browser = await chromium.launch()
const failures = []
let storageState
async function run(width, height) {
	const isMobile = width < 600
	const ctx = await browser.newContext({
		locale: 'zh-CN',
		viewport: { width, height },
		storageState,
		isMobile,
		hasTouch: isMobile,
	})
	const p = await ctx.newPage()
	p.setDefaultTimeout(10500)
	p.on('pageerror', (err) => failures.push(err.name))
	p.on('request', (req) => {
		const url = new URL(req.url())
		if (url.origin !== base && !['data:', 'blob:'].includes(url.protocol)) failures.push('external')
	})
	const button = p.locator('button.ar-open')
	const form = p.locator('.showcase-editor')
	const capture = (label) =>
		p.screenshot({ path: out + '/launcher-' + width + '-' + label + '.png', animations: 'disabled' })
	try {
		await p.goto(base + '/user/settings/showcase')
		if (!storageState) {
			await p.locator('input[autocomplete=username]').fill(login.username)
			await p.locator('#password').fill(login.password)
			await p.locator('button[type=submit]').click()
		}
		await expect(form).toBeVisible()
		await expect(button).toBeVisible()
		await expect(p.locator('.mast .ar-open')).toHaveCount(1)
		await expect
			.poll(() => p.evaluate(() => document.documentElement.style.getPropertyValue('--ar-footer')))
			.not.toBe('')
		const start = await button.boundingBox()
		const publish = await form.locator('footer').boundingBox()
		assert.ok(start.y + start.height <= publish.y - 3, 'launch button covers publish action')
		await capture('safe')
		const x = start.x + start.width / 2,
			y = start.y + start.height / 2
		if (isMobile) {
			const client = await ctx.newCDPSession(p)
			const dispatch = (type, y) =>
				client.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y }] })
			await dispatch('touchStart', y)
			await dispatch('touchMove', y + 108)
			await dispatch('touchEnd', y + 108)
			await client.detach()
		} else {
			await p.mouse.move(x, y)
			await p.mouse.down()
			await p.mouse.move(x, y + 108, { steps: 4 })
			await p.mouse.up()
		}
		const top = async () => (await button.boundingBox())?.y
		await expect.poll(top).toBeGreaterThan(start.y + 95)
		await expect(p.locator('.ar-dock')).toHaveCount(0)
		await capture('moved')
		await button.press('Shift+ArrowDown')
		await expect.poll(top).toBeGreaterThan(start.y + 154)
		await button.press('Home')
		await expect.poll(top).toBeCloseTo(start.y, 0)
		if (isMobile) await button.tap()
		else await button.click()
		const panel = p.locator('.ar-dock')
		await expect(panel).toBeVisible()
		await panel.locator(':scope > header button:has(.lucide-minus)').click()
		await expect(button).toBeVisible()
		await p.evaluate(() => document.activeElement?.blur())
		await p.keyboard.press('?')
		await expect(p.locator('dialog[data-guide-overlay]')).toBeVisible()
		await expect(button).toBeHidden()
		await p.keyboard.press('Escape')
		await expect(button).toBeVisible()
		storageState = await ctx.storageState()
		console.log(width, 'clear, moved, reset, dock, guide')
		assert.deepEqual(failures, [])
	} catch (e) {
		await capture('failed')
		throw e
	} finally {
		await ctx.close()
	}
}
try {
	for (const [w, h] of [
		[1366, 720],
		[320, 640],
		[390, 844],
		[768, 915],
		[900, 845],
		[2048, 1070],
	])
		await run(w, h)
} finally {
	await browser.close()
}
