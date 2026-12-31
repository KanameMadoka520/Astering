// Feed the same disposable mapper account and JSON stdin as wellness-rest.mjs.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { chromium, expect as baseExpect } from '@playwright/test'

const { site, password, today, width = 1366, evidence } = JSON.parse(readFileSync(0, 'utf8'))
assert.match(site, /^http:\/\/127\.0\.0\.1:[1-9]\d+$/)
assert.equal(process.env.DATABASE_URL, undefined)
assert.ok(password && Number.isInteger(width) && width >= 320)
assert.match(today, /^\d{4}-\d{2}-\d{2}$/)
const expect = baseExpect.configure({ timeout: 10000 })
const button = (root, name) => root.getByRole('button', { name, exact: true })
const convertPath = '/api/v2/media/convert-photo'
const savePath = '/api/v2/wellness/entries'
const uploadPath = '/api/v2/wellness/photo-uploads'
// The Python harness can run the test via node -e from web/ or as an ordinary module.
const root = new URL(
	import.meta.url.endsWith('/tests/wellness-camera.mjs') ? '../../' : '../',
	import.meta.url,
)
const sample = (name) =>
	readFileSync(new URL('server/crates/conversations/tests/fixtures/camera/' + name + '.heic', root))
const landscape = sample('sample8'),
	main10 = sample('sample10'),
	portrait = sample('rotated')

// All three synthetic samples have red and blue halves. Confirm the pixel order,
// not just the layout or the mere presence of an <img>.
async function picture(locator, rotated) {
	await locator.scrollIntoViewIfNeeded()
	await expect(locator).toBeVisible()
	const [width, height] = rotated ? [64, 96] : [96, 64]
	await expect(locator).toHaveJSProperty('naturalWidth', width)
	await expect(locator).toHaveJSProperty('naturalHeight', height)
	const [red, blue] = await locator.evaluate(async (img) => {
		await img.decode()
		const canvas = document.createElement('canvas')
		const w = (canvas.width = img.naturalWidth),
			h = (canvas.height = img.naturalHeight)
		const context = canvas.getContext('2d')
		context.drawImage(img, 0, 0)
		return [1, 3].map((q) => [
			...(w > h
				? context.getImageData((q * w) / 4, h / 2, 1, 1)
				: context.getImageData(w / 2, (q * h) / 4, 1, 1)
			).data,
		])
	})
	assert.ok(red[0] > 170 && red[2] < 100 && blue[0] < 100 && blue[2] > 150, 'camera orientation and colors')
}

const browser = await chromium.launch({
	args: ['--disable-background-networking', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'],
})
async function run(size) {
	const mobile = size < 600
	// Two intentionally blank historical dates in wellness_browser.py (n % 9 is 2 or 7).
	const day = new Date(Date.parse(today + 'T00:00:00Z') - (mobile ? 56 : 61) * 86400000)
		.toISOString()
		.slice(0, 10)
	const note = '午餐，番茄炒蛋和蔬菜 ' + size
	const context = await browser.newContext({
		baseURL: site,
		viewport: { width: size, height: mobile ? 800 : 980 },
		isMobile: mobile,
		hasTouch: mobile,
		locale: 'zh-CN',
		timezoneId: 'Asia/Shanghai',
		serviceWorkers: 'block',
	})
	let stage = 'login'
	let entryId,
		revision = 0
	const errors = [],
		writes = [],
		uploads = [],
		conversions = []
	await context.route('**/*', (route) => {
		const request = route.request()
		const url = new URL(request.url())
		if (url.protocol.startsWith('http') && url.origin !== site) {
			errors.push('external request')
			return route.abort()
		}
		if (!['GET', 'HEAD', 'OPTIONS'].includes(request.method())) {
			if (url.pathname.startsWith('/api/v2/ai/') && !url.pathname.endsWith('/read')) {
				errors.push('unexpected AI write')
				return route.abort()
			}
			if (url.pathname.startsWith('/api/v2/wellness/')) {
				if (request.method() === 'POST' && url.pathname === uploadPath) {
					uploads.push(request.headers()['content-type'])
					return route.continue()
				}
				const allowed =
					(request.method() === 'POST' && url.pathname === savePath && !entryId) ||
					(entryId && request.method() === 'PUT' && url.pathname === savePath + '/' + entryId) ||
					(entryId && request.method() === 'DELETE' && url.pathname === '/api/v2/wellness/entries/' + entryId)
				if (!allowed) {
					errors.push('unexpected journal change')
					return route.abort()
				}
				writes.push(request.method())
			}
		}
		return route.continue()
	})
	const page = await context.newPage()
	page.setDefaultTimeout(10000)
	page.on('pageerror', (err) => errors.push(err.name))
	page.on('response', (r) => {
		if (new URL(r.url()).pathname === convertPath) {
			conversions.push(r.status())
			if (
				r.status() === 200 &&
				(!r.headers()['content-type']?.startsWith('image/jpeg') ||
					!r.headers()['cache-control']?.includes('no-store'))
			)
				errors.push('unexpected camera response')
		}
	})
	const editor = page.locator('#wj-editor')
	const field = editor.locator('textarea')
	const input = editor.locator('input[type=file]')
	const row = page.locator('.wj-entry[data-kind=lunch]').filter({ hasText: note })
	const preview = editor.locator('.wj-draft-preview')
	async function storedPhoto(container, rotated, index = 0) {
		// Photos start loading only after their placeholder approaches the viewport.
		const slot = container.locator('.wj-photo').nth(index)
		await slot.scrollIntoViewIfNeeded()
		await picture(slot.locator('.wj-enlarge.loaded img'), rotated)
	}
	async function shot(label) {
		await page.evaluate(() => document.fonts.ready)
		const overflow = await page.evaluate(() =>
			[
				document.documentElement,
				...document.querySelectorAll(
					'.wj,.wj-page,.wj-record,dialog[open],dialog[open] .inner,.wj-form,.wj-editor-photo',
				),
			]
				.filter((node) => node.clientWidth && node.scrollWidth > node.clientWidth + 3)
				.map((node) => node.className),
		)
		assert.deepEqual(overflow, [], label + ' fits the viewport')
		await page.screenshot({
			path: join(evidence, 'camera-' + size + '-' + label + '.png'),
			animations: 'disabled',
		})
	}
	async function save(photoCount = 1) {
		const path = entryId ? savePath + '/' + entryId : savePath
		const [response] = await Promise.all([
			page.waitForResponse(
				(r) => r.request().method() === (entryId ? 'PUT' : 'POST') && new URL(r.url()).pathname === path,
			),
			button(page, '保存打卡').click(),
		])
		assert.match(response.request().headers()['content-type'], /^application\/json/)
		const photos = response.request().postDataJSON().photo_ids
		assert.equal(photos.length, photoCount)
		for (const id of photos) assert.match(id, /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/)
		assert.equal(response.status(), entryId ? 200 : 201)
		const data = await response.json()
		assert.ok(Number.isSafeInteger(data.id) && data.id > 0)
		if (entryId) assert.equal(data.id, entryId)
		assert.equal(data.revision, ++revision)
		entryId = data.id
		await expect(editor).toHaveCount(0)
		await expect(row.locator('.wj-photo')).toHaveCount(photoCount)
		return photos
	}
	try {
		await page.goto('/wellness')
		await page.locator('input[autocomplete=username]').fill('mapper')
		await page.locator('#password').fill(password)
		await page.locator('button[type=submit]').click()
		await expect(page.locator('.wj-meter.water')).toBeVisible()
		assert.equal(await page.evaluate(() => window.innerWidth), size)
		stage = 'select a still HEIC'
		await page.locator('.wj-date input').fill(day)
		await button(page, '记录午餐').click()
		await expect(editor.locator('input[type=date]')).toHaveValue(day)
		await expect(input).toHaveAttribute('accept', /\.heic,\.heif/)
		await expect(editor).toContainText('30 MiB')
		await field.fill(note)
		await input.setInputFiles({
			name: 'camera.HEIC',
			mimeType: mobile ? '' : 'image/heic',
			buffer: mobile ? main10 : landscape,
		})
		await picture(preview, false)
		await shot('preview')
		assert.deepEqual(writes, [])
		assert.deepEqual(uploads, [])
		stage = 'stage a photo, create and reopen'
		const [first] = await save()
		await storedPhoto(row, false)
		await page.reload()
		await expect(page.locator('.wj-date input')).toHaveValue(day)
		await storedPhoto(row, false)
		await button(row, '编辑打卡').click()
		await expect(field).toHaveValue(note)
		await storedPhoto(editor, false)

		stage = 'failed HEIC conversion retains prior image and text'
		await input.setInputFiles({
			name: 'partial.heic',
			mimeType: 'image/heic',
			buffer: landscape.subarray(0, 32),
		})
		await expect(editor.getByRole('alert')).toContainText('本站未能转换')
		await expect(field).toHaveValue(note)
		await storedPhoto(editor, false)
		assert.deepEqual(writes, ['POST'])
		assert.equal(uploads.length, 1)
		await button(editor, '移除照片 2').click()

		stage = 'append a rotated HEIF and check photo order'
		await input.setInputFiles({ name: 'rotated.heif', mimeType: 'image/jpeg', buffer: portrait })
		await picture(preview, true)
		await shot('append')
		const [retained, second] = await save(2)
		assert.equal(retained, first)
		assert.notEqual(second, first)
		await storedPhoto(row, false)
		await storedPhoto(row, true, 1)
		stage = 'remove just the first photo and reopen'
		await button(row, '编辑打卡').click()
		await button(editor, '移除照片 1').click()
		assert.deepEqual(await save(), [second])
		await storedPhoto(row, true)
		await page.reload()
		await storedPhoto(row, true)
		await shot('saved')
		assert.deepEqual(conversions, [200, 422, 200])
		assert.equal(uploads.length, 2)
		for (const type of uploads) assert.match(type, /^multipart\/form-data; boundary=/)
		stage = 'remove only the test entry'
		await button(row, '删除打卡').click()
		await button(page, '确认删除').click()
		await expect(row).toHaveCount(0)
		assert.deepEqual(writes, ['POST', 'PUT', 'PUT', 'DELETE'])
		assert.deepEqual(errors, [])
		console.log(
			'PASS',
			size,
			'HEIC preview, staged upload, failed addition preserves draft, ordered HEIF append, removal and reload',
		)
	} catch (error) {
		console.error(
			'Camera check failed',
			size,
			stage,
			stage === 'login' ? error.name : error.message.slice(0, 1000),
			JSON.stringify({ errors, writes, conversions }),
		)
		if (stage !== 'login')
			await page.screenshot({ path: join(evidence, 'camera-' + size + '-failure.png') }).catch(() => {})
		process.exitCode = 1
	} finally {
		await context.close()
	}
}

try {
	for (const size of [width < 600 ? 1366 : width, 390]) {
		await run(size)
		if (process.exitCode) break
	}
} finally {
	await browser.close()
}
