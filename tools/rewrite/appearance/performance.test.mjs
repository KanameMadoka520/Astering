/** Run offline from web with node --input-type=module <../tools/rewrite/appearance/performance.test.mjs */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { chromium } from '@playwright/test'
const file = process.env.PERFORMANCE_REVIEW
const output = process.env.PERFORMANCE_EVIDENCE
const target = pathToFileURL(file).href
const html = readFileSync(file, 'utf8')
assert.doesNotMatch(
	html,
	/(file:\/\/|\/(opt|mnt|tmp|home|root)\/|127\.0\.0\.1|localhost|github_pat_|bearer\s+|@@[A-Z]+@@|<script|https?:\/\/|<iframe|on[a-z]+=\s*"javascript)/iu,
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
			if (request.url() !== target) issues.push('network')
		})
		page.on('pageerror', (e) => issues.push(e.name))
		page.on('console', (msg) => {
			if (msg.type() === 'error') issues.push(msg.text().slice(0, 60))
		})
		await page.context().setOffline(true)
		await page.goto(target)
		assert.equal(await page.locator('svg').count(), 16)
		assert.equal(await page.locator('table').count(), 4)
		assert.equal(await page.locator('details').count(), 10)
		await page.screenshot({ path: output + '/perf-' + width + '.png' })
		for (const item of await page.locator('details summary').all()) await item.click()
		for (const hash of ['w1366', 'w390', 'method']) {
			await page.locator('nav a[href="#' + hash + '"]').click()
			assert.equal(new URL(page.url()).hash, '#' + hash)
		}
		await page.evaluate(() => {
			if (document.documentElement.scrollWidth > innerWidth) throw Error('width')
			for (const svg of document.querySelectorAll('svg')) {
				if (
					svg.clientWidth < 750 ||
					svg.clientHeight <= 0 ||
					!svg.querySelector('rect') ||
					!svg.getAttribute('aria-label')
				)
					throw Error('graph')
				for (const text of svg.querySelectorAll('text')) {
					const { x, y, width, height } = text.getBBox()
					const { width: w, height: h } = svg.viewBox.baseVal
					if (x < -1 || y < -2 || x + width > w + 1 || y + height > h + 2) throw Error('cropped text')
				}
			}
		})
		assert.deepEqual(issues, [])
		console.log(
			width,
			'offline: four tables, sixteen charts, ten disclosures, three chapter links, no external requests',
		)
		await page.close()
	}
} finally {
	await browser.close()
}
