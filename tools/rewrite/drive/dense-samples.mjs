import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
const { chromium } = createRequire(process.cwd() + '/package.json')('@playwright/test')

// Synthetic landscape originals, split between portrait and landscape.
const { art } = JSON.parse(readFileSync(0, 'utf8'))
assert.ok(art.endsWith('/art'))
const browser = await chromium.launch({ args: ['--disable-background-networking'] })
try {
	const page = await browser.newPage()
	await page.route('**/*', (r) => r.abort())
	for (let n = 0; n < 23; n++) {
		const encoded = await page.evaluate((n) => {
			const canvas = document.createElement('canvas'),
				ctx = canvas.getContext('2d')
			const w = (canvas.width = n % 4 === 0 ? 800 : 1280)
			const h = (canvas.height = n % 4 === 0 ? 1280 : 800)
			const color = [193, 215, 37, 225, 164, 258, 8][n % 7]
			const gradient = ctx.createLinearGradient(0, 0, w * 0.26, h * 0.71)
			gradient.addColorStop(0, 'hsl(' + color + ' 56% 43%)')
			gradient.addColorStop(0.82, 'hsl(' + (32 + n) + ' 81% 85%)')
			gradient.addColorStop(1, '#ffefe1')
			ctx.fillStyle = gradient
			ctx.fillRect(0, 0, w, h)
			ctx.fillStyle = '#ffefbc'
			ctx.beginPath()
			ctx.arc((0.24 + (n % 5) * 0.116) * w, 0.3 * h, Math.min(w, h) * 0.093, 0, Math.PI * 2)
			ctx.fill()
			for (let j = 0; j < 7; j++) {
				ctx.beginPath()
				ctx.moveTo(0, h)
				for (let x = 0; x < w; x++) {
					const a = (x / w) * 6.28 + n / 2 + j * 1.6
					const y =
						0.42 +
						j * 0.085 +
						0.068 * Math.cos(a * 1.2) +
						0.052 * Math.sin(a * 2.65) +
						0.016 * Math.cos(a * 14.2) +
						0.0045 * Math.sin(a * 92)
					ctx.lineTo(x, y * h)
				}
				ctx.lineTo(w, h)
				ctx.fillStyle = 'hsl(' + (color + j * 5) + ' 42% ' + (68 - j * 9) + '%)'
				ctx.fill()
			}
			return canvas.toDataURL('image/jpeg', 0.91).split(',')[1]
		}, n)
		writeFileSync(art + '/' + n + '.jpg', Buffer.from(encoded, 'base64'), { flag: 'wx' })
	}
} finally {
	await browser.close()
}
