import { chromium, expect } from '@playwright/test'
import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { createHash } from 'node:crypto'

const { base, folder, hash } = JSON.parse(await readFile('/dev/stdin', 'utf8'))
assert.match(base, /^http:\/\/127\.0\.0\.1:\d+$/)
assert.match(folder, /\/login-art-[a-z0-9-]+$/)
const browser = await chromium.launch()
const samples = []
try {
	for (const [width, height] of [
		[320, 640],
		[390, 844],
		[568, 320],
		[1366, 768],
	]) {
		const page = await browser.newPage({ viewport: { width, height }, serviceWorkers: 'block' })
		const responses = []
		const errors = []
		page.on('pageerror', (err) => errors.push(err.name))
		page.on('response', (res) => {
			if (/\/scene-01-[\w-]+\.webp$/.test(res.url())) responses.push(res)
		})
		await page.addInitScript(() => {
			performance.setResourceTimingBufferSize(2000)
			new PerformanceObserver((list) => {
				for (const entry of list.getEntries()) window.lcp = Math.round(entry.startTime)
			}).observe({ type: 'largest-contentful-paint', buffered: true })
		})
		await page.goto(base + '/login')
		const art = page.locator('section.plate')
		const password = page.locator('[autocomplete="current-password"]')
		await expect(password).toBeVisible()
		if (width === 568) await expect(art).toBeHidden()
		else {
			await expect(art).toBeVisible()
			await expect.poll(() => responses.length).toBe(1)
			assert.equal(responses[0].status(), 200)
			assert.equal(
				createHash('sha256')
					.update(await responses[0].body())
					.digest('hex'),
				hash,
			)
		}
		await page.evaluate(() => document.fonts.ready)
		await page.waitForTimeout(500)
		const { origin, ...timing } = await page.evaluate(() => ({
			origin: performance.timeOrigin,
			scrollWidth: document.documentElement.scrollWidth,
			lcp: window.lcp,
		}))
		// DevTools also records CSS image loads absent from the document's timing buffer.
		const request = responses[0]?.request().timing()
		if (request) {
			const start = request.startTime - origin
			assert.ok(start >= 0 && request.responseEnd >= 0)
			timing.image = [Math.round(start), Math.round(start + request.responseEnd)]
		}
		assert.ok(timing.scrollWidth <= width + 1)
		assert.ok(timing.lcp > 0)
		assert.deepEqual(errors, [])
		const sample = {
			width,
			height,
			...timing,
			requests: responses.length,
			plate: await art.boundingBox(),
			password: await password.boundingBox(),
		}
		samples.push(sample)
		await page.screenshot({ path: join(folder, width + '.png'), animations: 'disabled', caret: 'hide' })
		await page.close()
	}
} finally {
	await browser.close()
	await writeFile(join(folder, 'samples.json'), JSON.stringify(samples, null, 2))
}
console.log(
	'PASS login picture',
	samples.map(({ width, requests, image, lcp }) => ({ width, requests, image, lcp })),
)
