/** Offline reader integration, run in web with node --input-type=module. */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { chromium } from '@playwright/test'

const file = process.env.ALBUM_REVIEW
const output = process.env.ALBUM_EVIDENCE
const target = pathToFileURL(file).href
const html = readFileSync(file, 'utf8')
assert.doesNotMatch(
	html.replace(/data:image\/png;base64,[A-Za-z0-9+/=]+/g, 'data:'),
	/(file:\/\/|\/(opt|mnt|tmp|home|root)\/|127\.0\.0\.1|localhost|github_pat_|bearer\s+|@@[A-Z]+@@)/iu,
)
const browser = await chromium.launch()
try {
	for (const [width, height] of [
		[1366, 800],
		[390, 844],
		[320, 640],
	]) {
		const page = await browser.newPage({ viewport: { width, height }, reducedMotion: 'reduce' })
		const issues = []
		page.on('request', (request) => {
			if (!request.url().startsWith('file:') && !request.url().startsWith('data:')) issues.push('network')
		})
		page.on('pageerror', (e) => issues.push(e.name))
		page.on('console', (msg) => {
			if (msg.type() === 'error') issues.push(msg.text().slice(0, 60))
		})
		await page.context().setOffline(true)
		await page.goto(target)
		assert.equal(await page.locator('figure').count(), 29)
		assert.equal(await page.locator('section').count(), 7)
		await page.evaluate(async () => {
			for (const image of document.querySelectorAll('figure img')) {
				image.loading = 'eager'
				await image.decode()
				if (
					image.naturalWidth !== Number(image.getAttribute('width')) ||
					image.naturalHeight !== Number(image.getAttribute('height'))
				)
					throw Error('reduced resolution')
			}
			if (document.documentElement.scrollWidth > innerWidth) throw Error('width')
		})
		await page.screenshot({ path: output + '/album-' + width + '.png' })
		await page.locator('a[href="#c3"]').click()
		assert.equal(new URL(page.url()).hash, '#c3')
		await page.locator('#c3 button.plate').first().click()
		await page.locator('dialog[open]').waitFor()
		await page.locator('button.zoom').click()
		assert.deepEqual(
			await page.locator('dialog img').evaluate(async (img) => {
				await img.decode()
				return [img.clientWidth, img.clientHeight]
			}),
			[1440, 900],
		)
		await page.keyboard.press('ArrowRight')
		assert.equal(await page.locator('dialog img').getAttribute('alt'), '栏目目录')
		await page.keyboard.press('ArrowLeft')
		assert.equal(await page.locator('dialog img').getAttribute('alt'), '多列看板')
		await page.locator('.prev').click()
		assert.equal(await page.locator('dialog img').getAttribute('alt'), '海岸 · 静态')
		await page.keyboard.press('Escape')
		await page.locator('dialog').waitFor({ state: 'hidden' })
		await page.locator('#c3 button.plate').last().click()
		await page.screenshot({ path: output + '/album-' + width + '-full.png' })
		assert.equal(await page.locator('dialog').evaluate((e) => e.scrollWidth <= e.clientWidth), true)
		assert.equal(await page.locator('dialog img').getAttribute('alt'), '英文界面 · 150% 字号')
		await page.locator('button.close').click()
		assert.deepEqual(issues, [])
		console.log(width + ' OK · 29 PNGs · full resolution · keyboard · no network')
		await page.close()
	}
} finally {
	await browser.close()
}
