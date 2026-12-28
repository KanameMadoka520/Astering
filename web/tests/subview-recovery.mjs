/** Faults affect only immutable application modules on the isolated source origin. */
import assert from 'node:assert/strict'
import { expect as baseExpect } from '@playwright/test'
import { browser, url, LAB_LOGIN, ENGINE } from './view-lab.mjs'
assert.equal(url, process.env.VIEW_TEST_ORIGIN)
const expect = baseExpect.configure({ timeout: 8500 })
const width = { chromium: 1366, firefox: 320, webkit: 390 }[ENGINE]

async function journey(choice) {
	const context = await browser.newContext({
		serviceWorkers: 'block',
		viewport: { width, height: 844 },
		isMobile: ENGINE === 'webkit',
		hasTouch: width < 500,
		locale: 'zh-CN',
		reducedMotion: 'reduce',
	})
	const page = await context.newPage()
	page.setDefaultTimeout(9500)
	const errors = []
	const blocked = new Map()
	let documents = 0,
		writes = 0,
		stage = 'start'
	const click = (node) => (width < 500 ? node.tap() : node.click())
	page.on('pageerror', (err) => errors.push(err.name))
	await page.route('**/*', (route) => {
		const req = route.request()
		const address = new URL(req.url())
		if (address.origin !== url) return route.abort()
		if (req.resourceType() === 'document') documents++
		if (
			/^\/api\/v2\/(tasks|projects|drive|notes)(\/|$)/.test(address.pathname) &&
			!['GET', 'HEAD'].includes(req.method())
		)
			writes++
		const target = blocked.get(address.pathname)
		if (!target) return route.continue()
		target.tries++
		if (!target.outage && target.tries > 1) return route.continue()
		if (target.disconnect) return route.abort('connectionreset')
		return route.fulfill({
			status: 503,
			headers: { 'Cache-Control': 'no-store' },
			contentType: 'text/plain',
			body: 'Temporary maintenance',
		})
	})
	const interrupt = async (id, disconnect = false) => {
		const file = await page.evaluate(
			(id) =>
				document
					.querySelector('meta[name="astering:views"]')
					.content.split(' ')
					.find((e) => e.startsWith(id + '='))
					?.split('=')[1],
			id,
		)
		assert.match(file, /^[\w-]+-[\w-]{8}\.js$/)
		const target = { tries: 0, disconnect, id, outage: choice === 'manual' }
		blocked.set('/assets/' + file, target)
		return target
	}
	try {
		const result = await page.request.post(url + '/api/v2/login', {
			data: { username: 'mapper', password: LAB_LOGIN },
		})
		assert.equal(result.status(), 200)
		await page.goto(url + '/projects/9/64', { waitUntil: 'domcontentloaded' })
		const card = page.locator('[data-open]').first()
		await expect(card).toBeVisible()
		if (choice === 'inbox') {
			stage = 'notification tray'
			await interrupt('notifications/Panel')
			const bell = page.locator('button.bell:visible').first()
			await click(bell)
			const tray = page.locator('dialog.tray[open]')
			await expect(tray).toBeVisible()
			await page.keyboard.press('Escape')
			await expect(tray).toHaveCount(0)
			await click(bell)
			await expect(tray).toBeVisible()
		} else {
			stage = 'task drawer'
			await click(card)
			const trigger = page.locator('[data-edit-description]')
			await expect(trigger).toBeVisible()
			const manual = choice === 'manual'
			if (!manual) {
				await interrupt('tasks/AttachmentEditor')
				await interrupt('drive/Uploader')
			}
			const rich = await interrupt('editor/Editor', !manual)
			stage = 'attachment and rich editor'
			await click(trigger)
			const editor = page.locator('[contenteditable="true"][role="textbox"]')
			if (manual) {
				const retry = page.getByRole('button', { name: '重新加载', exact: true })
				await expect(retry).toBeVisible()
				await expect(editor).toHaveCount(0)
				assert.ok(rich.tries >= 2 && rich.tries <= 3)
				rich.outage = false
				stage = 'manual reload after outage'
				await click(retry)
			}
			await expect(editor.first()).toBeVisible()
			const original = await editor.first().innerText()
			stage = 'uploader'
			const picture = await page.evaluate(() => {
				const canvas = document.createElement('canvas')
				canvas.width = canvas.height = 12
				canvas.getContext('2d').fillRect(0, 0, 12, 12)
				return canvas.toDataURL('image/png').split(',')[1]
			})
			await page
				.getByLabel('正文图片文件')
				.setInputFiles({ name: 'field.png', mimeType: 'image/png', buffer: Buffer.from(picture, 'base64') })
			const modal = page.locator('dialog[open]').filter({ hasText: '图片处理' }).last()
			await expect(modal).toBeVisible()
			await click(modal.getByRole('button', { name: '取消', exact: true }))
			await expect(modal).toHaveCount(0)
			assert.equal(await editor.first().innerText(), original)
		}
		stage = 'counts'
		assert.equal(documents, 1)
		assert.equal(writes, 0)
		assert.deepEqual(errors, [])
		for (const { id, tries } of blocked.values()) {
			const extra = Number(choice === 'manual')
			assert.ok(tries >= 2 + extra && tries <= 3 + extra, id + ' attempts ' + tries)
		}
		console.log(
			'PASS',
			ENGINE,
			width,
			choice,
			Array.from(blocked.values(), (e) => e.tries),
			documents,
			writes,
		)
	} catch (e) {
		console.log(
			'FAIL',
			ENGINE,
			width,
			stage,
			errors,
			documents,
			writes,
			Array.from(blocked.values()),
			e.name,
			e.stack
				?.split('\n')
				.filter((l) => l.includes('subview-recovery.mjs'))
				.slice(-3),
		)
		process.exitCode = 1
	} finally {
		await context.close()
	}
}
try {
	for (const choice of ['inbox', 'editor', 'manual']) await journey(choice)
} finally {
	await browser.close()
}
