// Use generated scenery in a normal isolated project. Only setup uses the API.
// Timed pauses below are for reading the recording, never a latency benchmark.
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { chromium, expect } from '@playwright/test'

const { site, password, widths, output, proxy, art } = JSON.parse(readFileSync(0, 'utf8'))
assert.match(site, /^http:\/\/127\.0\.0\.1:\d+$/)
assert.ok(password && Number.isInteger(proxy) && art.endsWith('/art'))
const browser = await chromium.launch({
	args: [
		'--disable-background-networking',
		'--disable-component-update',
		'--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1',
		'--proxy-server=http://127.0.0.1:' + proxy,
		'--proxy-bypass-list=127.0.0.1',
	],
})

async function story(width) {
	const mobile = width < 600
	const viewport = { width, height: width === 320 ? 640 : 844 }
	const context = await browser.newContext({
		baseURL: site,
		serviceWorkers: 'block',
		viewport,
		recordVideo: { dir: output, size: viewport },
		isMobile: mobile,
		hasTouch: mobile,
		locale: 'zh-CN',
		timezoneId: 'Asia/Shanghai',
	})
	const api = context.request
	const project = '山地观测 · 北麓'
	const title = '确认北坡机位'
	const names = ['海岸线', '低云', '北坡日出', '最后一班车']
	const issues = []
	let page, clip
	let saved = false
	try {
		const login = await api.post('/api/v2/login', { data: { username: 'atlas' + width, password } })
		assert.equal(login.status(), 200)
		const { token } = await login.json()
		assert.ok(token)
		const call = async (path, method = 'GET', body = {}, extra = {}) => {
			const response = await api.fetch('/api/v2' + path, {
				method,
				maxRedirects: 0,
				headers: { Authorization: 'Bearer ' + token, ...extra },
				...body,
			})
			assert.ok(response.ok() || response.status() === 304, method + ' ' + path + ' ' + response.status())
			return response
		}
		await call(
			'/user/settings/general',
			'PATCH',
			{ data: { language: 'zh-CN' } },
			{ 'Content-Type': 'application/merge-patch+json' },
		)
		const created = await (await call('/projects', 'POST', { data: { title: project } })).json()
		const task = await (
			await call('/projects/' + created.id + '/tasks', 'POST', {
				data: { title, description: '<p>日出前沿北坡上行。用网盘中的勘景照片确认机位和拍摄方向。</p>' },
			})
		).json()
		const path = '/tasks/' + task.id
		const files = []
		for (const [i, name] of names.entries()) {
			const file = {
				name: name + '.jpg',
				mimeType: 'image/jpeg',
				buffer: readFileSync(art + '/' + [1, 3, 2, 4][i] + '.jpg'),
			}
			const record = await (await call('/drive/files', 'POST', { multipart: { file } })).json()
			assert.ok(record.file_id)
			files.push({ id: record.file_id, ...file })
		}
		const photo = files[2]
		page = await context.newPage()
		clip = page.video()
		const requests = []
		page.setDefaultTimeout(13_000)
		page.on('pageerror', (e) => issues.push(e.name))
		page.on('request', (request) => {
			const url = new URL(request.url())
			if (['http:', 'https:'].includes(url.protocol) && url.origin !== site) issues.push('origin')
			if (url.pathname.startsWith('/api/v2/drive/') && request.method() !== 'GET')
				requests.push(request.method() + ' ' + url.pathname)
		})
		const button = (label) => page.getByRole('button', { name: label, exact: true })
		const row = () => page.locator('button.record[data-file="' + photo.id + '"]:visible')
		const pause = (duration = 690) => page.waitForTimeout(duration)
		const focus = async (locator) => {
			await locator.waitFor({ state: 'visible' })
			await locator.evaluate((el) =>
				el.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'smooth' }),
			)
			await pause(530)
			await expect(locator).toBeInViewport({ ratio: 0.72 })
		}
		const action = async (locator) => {
			await focus(locator)
			if (mobile) await locator.tap()
			else {
				const box = await locator.boundingBox()
				await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 7 })
				await pause(130)
				await locator.click()
			}
		}
		const sample = async (id) => {
			await pause()
			const overflow = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)
			assert.ok(overflow <= 1, id + ' horizontal overflow ' + overflow)
			await page.screenshot({ path: output + '/drive-' + width + '-' + id + '.png' })
		}
		await page.goto(path, { waitUntil: 'domcontentloaded' })
		await button('从网盘选择').waitFor()
		await page.evaluate(() => (window.recordingRoot = document))
		await sample('task')
		await action(button('从网盘选择'))
		await row().locator('img').waitFor()
		await action(row())
		await expect(row()).toHaveAttribute('aria-pressed', 'true')
		await sample('picker')
		await action(button('使用所选文件'))
		const cover = button('设为封面 ' + photo.name)
		await focus(cover)
		await sample('attached')
		await action(cover)
		await button('取消封面 ' + photo.name).waitFor()
		await action(page.locator('[data-detail-close]'))
		await expect(page.locator('[data-detail-close]')).toHaveCount(0)
		const drive = page.locator('a[href="/drive"]:visible').first()
		if (!(await drive.isVisible())) await action(button('打开导航'))
		await action(drive)
		await row().locator('img').waitFor()
		await sample('library')
		await action(row())
		const link = page.getByRole('link', { name: new RegExp(title) }).first()
		await focus(link)
		await sample('usage')
		await action(link)
		await button('取消封面 ' + photo.name).waitFor()
		await focus(page.locator('.cover img:visible').first())
		await sample('return')
		await pause(975)
		assert.equal(await page.evaluate(() => document === window.recordingRoot), true)
		assert.deepEqual(issues, [])
		assert.deepEqual(requests, ['POST /api/v2/drive/files/' + photo.id + '/attach'])
		const now = await (await call(path)).json()
		assert.equal(now.attachments.length, 1)
		const [attachment] = now.attachments
		assert.equal(attachment.file.id, photo.id)
		assert.equal(now.cover_image_attachment_id, attachment.id)
		assert.equal((await (await call('/drive/files')).json()).total, 4)
		for (const file of ['/drive/files/' + photo.id + '/download', path + '/attachments/' + attachment.id])
			assert.deepEqual(await (await call(file)).body(), photo.buffer)
		writeFileSync(
			output + '/journey-' + width + '.json',
			JSON.stringify(
				{
					width,
					height: viewport.height,
					browser: browser.version(),
					mobile,
					requests,
					gallery: 4,
					attachmentBytes: photo.buffer.length,
					sameDocument: true,
					attachmentAndCover: true,
					issues,
				},
				null,
				2,
			) + '\n',
		)
		saved = true
		console.log('PASS', width, 'Drive picker, cover, usage link, same document and original bytes')
	} catch (e) {
		if (page) await page.screenshot({ path: output + '/failure-' + width + '.png' }).catch(() => {})
		throw e
	} finally {
		await context.close()
		if (clip) {
			await clip.saveAs(output + '/drive-' + width + (saved ? '' : '-failed') + '.webm')
			await clip.delete()
		}
	}
}

try {
	for (const width of widths) await story(width)
} finally {
	await browser.close()
}
