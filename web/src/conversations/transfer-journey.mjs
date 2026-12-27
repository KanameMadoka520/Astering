import assert from 'node:assert/strict'
import { expect } from '@playwright/test'

// Use only synthetic local files and the injected account. Keep the final
// request in each journey manual. An interrupted upload must never send a turn.
export async function uploadJourney(page, base, shot, name) {
	const text = page.locator('.ar-composer textarea')
	const modal = page.locator('.ar-modal[open]').filter({ has: page.locator('.ar-queue') })
	const stamps = []
	let creations = 0,
		messages = 0
	const inspect = (req) => {
		if (req.method() !== 'POST') return
		const url = new URL(req.url())
		if (url.pathname === '/api/v2/ai/conversations') creations++
		if (url.pathname.endsWith('/messages')) messages++
	}
	page.on('request', inspect)
	const endpoint = /\/ai\/conversations\/[a-f0-9-]+\/attachments$/
	await page.route(endpoint, async (route) => {
		const req = route.request()
		if (req.method() !== 'POST') return route.fallback()
		assert.equal(new URL(req.url()).origin, new URL(base).origin)
		const arr = req.postDataBuffer()
		const filename = arr?.toString('latin1').match(/filename="([^"]+)"/)?.[1] ?? 'blob'
		stamps.push(filename)
		if (stamps.length === 2) return route.fulfill({ status: 503, json: { detail: 'synthetic outage' } })
		await route.continue()
	})
	try {
		await page.goto(base + 'ai')
		await text.fill('draft remains')
		const put = (opts) =>
			text.evaluate((node, { type, n, images }) => {
				const data = new DataTransfer()
				for (let i = 0; i < n; i++) {
					if (images) {
						const c = document.createElement('canvas')
						c.width = c.height = 64
						const ctx = c.getContext('2d')
						ctx.fillStyle = i ? 'black' : 'gray'
						ctx.fillRect(0, 0, 64, 64)
						const png = Uint8Array.from(atob(c.toDataURL('image/png').split(',')[1]), (b) => b.charCodeAt(0))
						data.items.add(new File([png], 'proof-' + i + '.png', { type: 'image/png' }))
					} else data.items.add(new File(['proof ' + i], 'proof-' + i + '.txt', { type: 'text/plain' }))
				}
				const emit = (type) => {
					const event = new Event(type, { bubbles: true, cancelable: true })
					Object.defineProperty(event, type === 'paste' ? 'clipboardData' : 'dataTransfer', { value: data })
					return node.dispatchEvent(event)
				}
				if (type === 'drop') {
					emit('dragenter')
					emit('dragover')
				}
				return emit(type)
			}, opts)
		assert.equal(await put({ type: 'paste', n: 17 }), false)
		await expect(page.locator('.ar-warning')).toContainText('16')
		await expect(modal).toHaveCount(0)
		assert.equal(creations, 0)
		assert.equal(await put({ type: 'paste', n: 2 }), false)
		await expect(modal.locator('li')).toHaveCount(2)
		assert.equal(creations, 0)
		await page.keyboard.press('Escape')
		await expect(modal).toHaveCount(0)
		assert.equal(creations, 0)
		assert.equal(await put({ type: 'drop', n: 2, images: true }), false)
		const webp = modal.getByRole('button', { name: /WebP/ })
		if (
			await page.evaluate(() =>
				document.createElement('canvas').toDataURL('image/webp').startsWith('data:image/webp'),
			)
		) {
			await webp.click()
		} else await modal.locator('.solid').click()
		await expect(modal.locator('[data-stage=done]')).toHaveCount(1)
		await expect(modal.locator('[data-stage=failed] button')).toBeEnabled()
		await shot(page, name + '-partial')
		assert.equal(creations, 1)
		const fail = stamps[1]
		await modal.locator('[data-stage=failed] button').click()
		await expect(modal).toHaveCount(0)
		await expect(page.locator('.ar-draft .ar-file')).toHaveCount(2)
		for (const stem of ['proof-0', 'proof-1'])
			await expect(page.locator('.ar-draft .ar-files')).toContainText(stem)
		assert.equal(stamps.length, 3)
		assert.equal(stamps[2], fail)
		assert.equal(creations, 1)
		await expect(text).toHaveValue('draft remains')
		assert.equal(await put({ type: 'paste', n: 1 }), false)
		await modal.locator('button.solid').click()
		await expect(page.locator('.ar-draft .ar-file')).toHaveCount(3)
		await expect(text).toHaveValue('draft remains')
		assert.ok(
			await page.locator('.ar-draft .ar-files').evaluate((node) => node.scrollWidth <= node.clientWidth),
		)
		assert.equal(messages, 0)
		assert.equal(creations, 1)
		await shot(page, name + '-attachments')
		console.log('verified attachment retry, drop and paste', name, stamps.join(' '))
	} finally {
		page.off('request', inspect)
		await page.unroute(endpoint)
	}
}
