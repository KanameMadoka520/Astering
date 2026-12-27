/** Browser and privacy checks for the self-contained review. */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { chromium, expect } from '@playwright/test'
const network = Boolean(process.env.NETWORK_REPORT)
const mobile = !network && Boolean(process.env.MOBILE_REPORT)
const file = process.env.NETWORK_REPORT || process.env.MOBILE_REPORT || process.env.TOUCH_REPORT
const target = pathToFileURL(file).href
const html = readFileSync(file, 'utf8')
assert.doesNotMatch(
	html,
	/(file:\/\/|\/(opt|mnt|tmp|home|root)\/|127\.0\.0\.1|localhost|github_pat_|bearer\s+|@@[A-Z]+@@|<script|https?:\/\/|<iframe|on[a-z]+=\s*"javascript)/iu,
)
const browser = await chromium.launch()
try {
	for (const [width, height] of [
		[320, 640],
		[390, 844],
		[1366, 800],
	]) {
		const page = await browser.newPage({ viewport: { width, height }, offline: true })
		const errors = []
		page.on('pageerror', (e) => errors.push(e.name))
		page.on('request', (r) => {
			if (r.url() !== target) errors.push('external')
		})
		await page.goto(target)
		await expect(page.locator('.chart')).toHaveCount(network ? 56 : mobile ? 38 : 16)
		await expect(page.locator('details')).toHaveCount(network ? 8 : mobile ? 0 : 4)
		await expect(page.locator('img')).toHaveCount(network || mobile ? 0 : 7)
		for (const node of await page.locator('summary').all()) await node.click()
		if (network) await expect(page.locator('.strip')).toHaveCount(224)
		for (const hash of network
			? ['cache0', 'cache1', 'wire0', 'wire1', 'method']
			: mobile
				? ['open', 'stations', 'page', 'slow', 'trace']
				: ['response', 'net0', 'zoom', 'method']) {
			await page.locator('nav a[href="#' + hash + '"]').click()
			assert.equal(new URL(page.url()).hash, '#' + hash)
		}
		await page.evaluate(async () => {
			for (const node of document.querySelectorAll('img')) {
				node.scrollIntoView()
				await node.decode()
				if (node.naturalWidth !== 320 && node.naturalWidth !== 390) throw Error('wrong width')
			}
			if (document.documentElement.scrollWidth > innerWidth) throw Error('horizontal overflow')
			for (const node of document.querySelectorAll('.chart,.samples,.strip,table,summary,figure,output,section')) {
				if (node.scrollWidth > node.clientWidth + 1) throw Error('clipped ' + node.tagName)
			}
			scrollTo(0, 0)
		})
		if (process.env.PROFILE_BOARD)
			await page.screenshot({
				path:
					process.env.PROFILE_BOARD +
					(network ? '/network-review-' : mobile ? '/mobile-review-' : '/offline-review-') +
					width +
					'.png',
			})
		assert.deepEqual(errors, [])
		console.log(
			width +
				(network
					? 'px: 56 paired charts, 32 timelines, no external traffic'
					: mobile
						? 'px: 38 paired mobile charts, five chapters, no external traffic'
						: 'px: 16 paired charts, four disclosures, seven synthetic screenshots, no external traffic'),
		)
		await page.close()
	}
} finally {
	await browser.close()
}
