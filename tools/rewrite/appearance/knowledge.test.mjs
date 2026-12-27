/** Verify the local knowledge review with the browser completely offline. */
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync, mkdirSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { chromium, expect } from '@playwright/test'

const file = process.env.ALBUM_REVIEW
const output = process.env.ALBUM_EVIDENCE
const target = pathToFileURL(file).href
const selection = JSON.parse(readFileSync('../tools/rewrite/appearance/knowledge.json', 'utf8'))
const images = selection.flatMap((c) => c.rows.flat())
const html = readFileSync(file, 'utf8')
const blobs = [...html.matchAll(/data:image\/png;base64,([A-Za-z0-9+/=]+)/g)]
assert.equal(blobs.length, images.length)
for (const [i, raw] of blobs.entries()) {
	assert.equal(createHash('sha256').update(Buffer.from(raw[1], 'base64')).digest('hex'), images[i].sha256)
}
assert.doesNotMatch(
	html.replace(/data:image\/png;base64,[A-Za-z0-9+/=]+/g, 'data:'),
	/(file:\/\/|\/(opt|mnt|tmp|home|root)\/|127\.0\.0\.1|localhost|github_pat_|bearer\s+|@@[A-Z]+@@)/iu,
)
mkdirSync(output, { recursive: true })
const browser = await chromium.launch()
try {
	for (const [width, height] of [
		[1366, 800],
		[390, 844],
		[320, 640],
	]) {
		const page = await browser.newPage({ viewport: { width, height }, reducedMotion: 'reduce' })
		const issues = []
		page.on('request', (req) => {
			if (!req.url().startsWith('file:') && !req.url().startsWith('data:')) issues.push('external')
		})
		page.on('pageerror', (err) => issues.push(err.name))
		page.on('console', (msg) => {
			if (msg.type() === 'error') issues.push('console')
		})
		await page.context().setOffline(true)
		await page.goto(target)
		await expect(page.locator('figure')).toHaveCount(images.length)
		await page.evaluate(async () => {
			for (const img of document.querySelectorAll('figure img')) {
				img.loading = 'eager'
				await img.decode()
				if (
					img.naturalWidth !== Number(img.getAttribute('width')) ||
					img.naturalHeight !== Number(img.getAttribute('height'))
				)
					throw Error('Resolution')
			}
			if (document.documentElement.scrollWidth > innerWidth) throw Error('Horizontal overflow')
		})
		await page.screenshot({ path: output + '/cover-' + width + '.png' })
		const modal = page.locator('dialog')
		const preview = modal.locator('img')
		for (const [index, chapter] of selection.entries()) {
			const id = '#c' + (index + 1)
			await page.locator('a[href="' + id + '"]').click()
			assert.equal(new URL(page.url()).hash, id)
			const buttons = page.locator(id + ' button.plate')
			const flat = chapter.rows.flat()
			await buttons.first().click()
			await expect(preview).toHaveAttribute('alt', flat[0].title)
			await page.locator('button.zoom').click()
			await preview.evaluate(async (img) => {
				await img.decode()
				if (img.clientWidth !== img.naturalWidth || img.clientHeight !== img.naturalHeight)
					throw Error('Zoom')
			})
			await page.keyboard.press('ArrowRight')
			await expect(preview).toHaveAttribute('alt', flat[1].title)
			await page.keyboard.press('ArrowLeft')
			await expect(preview).toHaveAttribute('alt', flat[0].title)
			await page.keyboard.press('Escape')
			await expect(modal).toBeHidden()
			await buttons.last().click()
			await expect(preview).toHaveAttribute('alt', flat.at(-1).title)
			assert.equal(await modal.evaluate((e) => e.scrollWidth <= e.clientWidth), true)
			if (index === 1) await page.screenshot({ path: output + '/full-' + width + '.png' })
			await modal.locator('button.close').click()
			await expect(modal).toBeHidden()
		}
		assert.deepEqual(issues, [])
		console.log(
			width,
			'passed',
			selection.length,
			'chapters',
			images.length,
			'original images, no external requests',
		)
		await page.close()
	}
} finally {
	await browser.close()
}
