/** Compare the rendered inline mark and the original face in the same engine.
 * The face is deliberately loaded for comparison only after measuring the
 * real board. No screenshot is uploaded or contains real project data. */
import assert from 'node:assert/strict'
import { browser, out, url, ENGINE, LAB_LOGIN } from './lab.mjs'
import { expect } from '@playwright/test'
try {
	const page = await browser.newPage({
		locale: 'zh-CN',
		viewport: { width: 1366, height: 820 },
		reducedMotion: 'reduce',
	})
	const issues = []
	let requests = 0
	page.on('pageerror', (e) => issues.push(e.name))
	page.on('request', (req) => {
		const u = new URL(req.url())
		if (u.origin !== url && !['data:', 'blob:'].includes(u.protocol)) issues.push('external')
		if (/\/anybody-[\w-]+\.woff2$/.test(u.pathname)) requests++
	})
	assert.equal(
		(
			await page.request.post(url + '/api/v2/login', { data: { username: 'mapper', password: LAB_LOGIN } })
		).status(),
		200,
	)
	await page.goto(url + '/projects/12/76')
	await page.locator('[data-board] [data-card] [data-open]').first().waitFor()
	const link = page.locator('.mast').getByRole('link', { name: 'Astering', exact: true })
	for (const [width, tone, zoom] of [
		[1366, 'light', 100],
		[390, 'dark', 100],
		[320, 'stars', 150],
		[1366, 'stars', 150],
	]) {
		await page.setViewportSize({ width, height: 820 })
		await page.evaluate(
			async ({ tone, zoom }) => {
				document.documentElement.dataset.tone = tone
				document.documentElement.style.fontSize = zoom + '%'
				await document.fonts.ready
			},
			{ tone, zoom },
		)
		if (width <= 375) {
			// Project controls take precedence on the narrowest toolbar.
			await expect(link).toBeHidden()
			await page.getByRole('button', { name: '打开导航' }).click()
			const mark = page.locator('dialog[open] .brand')
			await expect(mark).toBeVisible()
			await expect(mark.locator('.name')).toHaveText('Astering')
			await mark.screenshot({ path: out + '/header-' + width + '-' + zoom + '.png' })
			await page.keyboard.press('Escape')
			continue
		}
		await expect(link).toBeVisible()
		await expect(link).toHaveAccessibleName('Astering')
		await expect(link.locator('.brand .word')).toHaveAttribute('aria-hidden', 'true')
		await expect(link.locator('.brand .name')).toHaveText('Astering')
		const result = await link.evaluate((el) => {
			const w = el.querySelector('.word')
			const rect = w.getBoundingClientRect()
			const emblem = el.querySelector('.mark').getBoundingClientRect()
			return {
				width: rect.width,
				em: parseFloat(getComputedStyle(w).fontSize),
				edge: Math.max(rect.right, emblem.right),
				icon: emblem.width,
				page: document.documentElement.scrollWidth,
				current: getComputedStyle(w).fill === getComputedStyle(el).color,
			}
		})
		assert.ok(result.current && result.icon === 32 && result.edge <= width + 1 && result.page <= width + 1)
		assert.ok(Math.abs(result.width - result.em * 4.673) < 0.25)
		await page.locator('.mast').screenshot({ path: out + '/header-' + width + '-' + zoom + '.png' })
	}
	assert.equal(requests, 0, 'Board shell must not load a display heading font')
	const original = await page.evaluate(async () => {
		await document.fonts.load('820 160px Anybody', 'Astering')
		const area = document.createElement('div')
		area.id = 'wordmark-proof'
		area.style =
			'background:white;color:black;position:fixed;z-index:50000;left:0;top:0;width:800px;height:400px;font:820 160px/1 Anybody;letter-spacing:-.055em'
		const metrics = []
		for (const vector of [false, true]) {
			const wrapper = document.createElement('div')
			wrapper.style = 'display:flex;align-items:center;width:800px;height:200px;padding-left:18px'
			const span = document.createElement('span')
			if (vector) span.append(document.querySelector('.mast .word').cloneNode(true))
			else span.textContent = 'Astering'
			span.style = 'display:flex;align-items:center;font:inherit;letter-spacing:inherit'
			wrapper.append(span)
			area.append(wrapper)
			document.body.append(area)
			metrics.push(span.getBoundingClientRect().width)
		}
		return metrics
	})
	const bytes = await page.locator('#wordmark-proof').screenshot({ path: out + '/wordmark.png' })
	const delta = await page.evaluate(async (base64) => {
		const img = new Image()
		img.src = 'data:image/png;base64,' + base64
		await img.decode()
		const canvas = document.createElement('canvas')
		canvas.width = img.width
		canvas.height = img.height
		const g = canvas.getContext('2d')
		g.drawImage(img, 0, 0)
		const { data } = g.getImageData(0, 0, img.width, img.height)
		let common = 0,
			all = 0
		for (let i = 0; i < data.length / 2; i += 4) {
			const a = 255 - data[i],
				b = 255 - data[i + data.length / 2]
			common += Math.min(a, b)
			all += Math.max(a, b)
		}
		return common / all
	}, bytes.toString('base64'))
	console.log(
		ENGINE,
		'advance',
		original,
		'ink intersection/union',
		delta,
		'cold board display-font requests',
		0,
	)
	assert.equal(requests, 1)
	assert.ok(Math.abs(original[0] - original[1]) < 2)
	assert.ok(delta > 0.9)
	assert.deepEqual(issues, [])
} finally {
	await browser.close()
}
