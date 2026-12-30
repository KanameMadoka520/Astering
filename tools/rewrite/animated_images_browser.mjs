import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { chromium, expect, request } from '@playwright/test'

const { site, account, password, evidence, width } = JSON.parse(readFileSync(0, 'utf8'))
assert.match(site, /^http:\/\/127\.0\.0\.1:\d+$/)
assert.match(account, /^animated-[a-f0-9]{12}$/)
assert.ok(password && [390, 1366].includes(width))

function fixtureGif() {
	const width = 32
	const height = 24
	const screen = Buffer.from([width, 0, height, 0, 0x80, 0, 0, 255, 0, 0, 0, 255, 0])
	const repeat = Buffer.from('21ff0b4e45545343415045322e300301000000', 'hex')
	function frame(color) {
		// A clear code before each pixel keeps every LZW code three bits long.
		const pixelCodes = Array.from({ length: width * height }, () => [4, color]).flat()
		pixelCodes.push(5)
		const pixels = Buffer.alloc(Math.ceil((pixelCodes.length * 3) / 8))
		for (const [index, code] of pixelCodes.entries()) {
			const bit = index * 3
			const offset = bit >>> 3
			const shift = bit & 7
			pixels[offset] |= code << shift
			if (shift > 5) pixels[offset + 1] |= code >>> (8 - shift)
		}
		const blocks = []
		for (let i = 0; i < pixels.length; i += 255) {
			const block = pixels.subarray(i, i + 255)
			blocks.push(Buffer.from([block.length]), block)
		}
		const control = Buffer.from([0x21, 0xf9, 4, 0, 40, 0, 0, 0])
		const image = Buffer.from([0x2c, 0, 0, 0, 0, width, 0, height, 0, 0, 2])
		return Buffer.concat([control, image, ...blocks, Buffer.from([0])])
	}
	return Buffer.concat([Buffer.from('GIF89a'), screen, repeat, frame(0), frame(1), Buffer.from([0x3b])])
}

const animation = fixtureGif()
const file = (name) => ({ name, mimeType: 'image/gif', buffer: animation })
const browser = await chromium.launch({
	args: [
		'--disable-background-networking',
		'--disable-component-update',
		'--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1',
	],
})
const context = await browser.newContext({
	baseURL: site,
	viewport: { width, height: width < 500 ? 844 : 960 },
	isMobile: width < 500,
	hasTouch: width < 500,
	locale: 'zh-CN',
	reducedMotion: 'no-preference',
	serviceWorkers: 'block',
})
const external = []
await context.route('**/*', (route) => {
	const url = new URL(route.request().url())
	if ((url.protocol === 'http:' || url.protocol === 'https:') && url.origin !== site) {
		external.push(url.origin)
		return route.abort()
	}
	return route.continue()
})
const page = await context.newPage()
const transport = await request.newContext({ baseURL: site })
const errors = []
const results = {}
let stage = 'setup'
page.on('pageerror', (error) => errors.push(error.name))
page.setDefaultTimeout(13_000)
const button = (name) => page.getByRole('button', { name, exact: true })
const dialog = () => page.locator('dialog[open]').last()
const path = (api) => '/api/v2' + api

async function assertAnimation(label, locator) {
	stage = label
	await expect(locator).toBeVisible()
	const result = await locator.evaluate(async (image) => {
		await image.decode()
		const response = await fetch(image.currentSrc)
		if (!response.ok) throw new Error('Unable to read displayed image')
		const blob = await response.blob()
		const decoder = new ImageDecoder({ type: blob.type, data: await blob.arrayBuffer() })
		try {
			await decoder.tracks.ready
			const track = decoder.tracks.selectedTrack
			const colors = []
			const delays = []
			const canvas = new OffscreenCanvas(1, 1)
			const context = canvas.getContext('2d')
			for (let frameIndex = 0; frameIndex < Math.min(track.frameCount, 2); frameIndex++) {
				const { image: frame } = await decoder.decode({ frameIndex })
				try {
					context.drawImage(frame, 0, 0, 1, 1)
					colors.push([...context.getImageData(0, 0, 1, 1).data])
					delays.push(frame.duration)
				} finally {
					frame.close()
				}
			}
			return {
				mime: blob.type,
				count: track.frameCount,
				looping: track.repetitionCount === Infinity,
				colors,
				delays,
			}
		} finally {
			decoder.close()
		}
	})
	assert.equal(result.mime, 'image/gif', label)
	assert.equal(result.count, 2, label)
	assert.equal(result.looping, true, label)
	assert.deepEqual(
		result.colors,
		[
			[255, 0, 0, 255],
			[0, 255, 0, 255],
		],
		label,
	)
	assert.deepEqual(result.delays, [400_000, 400_000], label)
	results[label] = result
	console.log('PASS', label, 'two distinct 400 ms frames and an infinite loop')
}

try {
	const login = await transport.post(path('/login'), {
		data: { username: account, password },
		headers: { Origin: site },
	})
	assert.equal(login.status(), 200)
	const { token } = await login.json()
	assert.ok(token)
	const api = async (target, method = 'GET', data) => {
		const response = await transport.fetch(path(target), {
			method,
			headers: { Origin: site, Authorization: 'Bearer ' + token },
			data,
			maxRedirects: 0,
		})
		assert.ok(response.ok(), method + ' ' + target + ' ' + response.status())
		return response
	}
	const project = await (await api('/projects', 'POST', { title: '动图验收项目' })).json()
	const task = await (
		await api('/projects/' + project.id + '/tasks', 'POST', { title: '动图验收任务' })
	).json()
	const taskPath = '/tasks/' + task.id

	stage = 'upload avatar'
	await page.goto('/user/settings/avatar')
	await page.locator('input[autocomplete=username]').fill(account)
	await page.locator('#password').fill(password)
	await page.locator('button[type=submit]').click()
	const source = page.getByRole('combobox', { name: '头像来源', exact: true })
	await expect(source).toBeVisible()
	await source.selectOption('upload')
	await page.getByLabel('选择图片', { exact: true }).setInputFiles(file('animated-avatar.gif'))
	await expect(page.getByText('上传动图原件，显示头像时按原图居中裁切。')).toBeVisible()
	await expect(page.getByRole('checkbox', { name: '裁剪为方形', exact: true })).toHaveCount(0)
	await page.getByRole('button', { name: /^(保存|保存头像)$/ }).click()
	await expect(page.getByText(/头像已更新。|头像设置成功！/)).toBeVisible()
	await page.reload()
	await assertAnimation('saved avatar', page.getByRole('img', { name: '当前头像', exact: true }))

	stage = 'upload task attachment'
	await page.goto(taskPath)
	const choose = page.waitForEvent('filechooser')
	await button('上传附件').click()
	const attachmentName = 'animated-task.gif'
	await (await choose).setFiles(file(attachmentName))
	await expect(dialog()).toContainText('GIF、动画 PNG 和动画 WebP 将保留原件上传。')
	await dialog().getByRole('button', { name: '开始上传', exact: true }).click()
	await expect(dialog()).toContainText('已上传 1 / 1')
	await dialog().getByRole('button', { name: '完成', exact: true }).click()

	await button('设为封面 ' + attachmentName).click()
	await button('取消封面 ' + attachmentName).waitFor()
	await page.reload()
	await button('取消封面 ' + attachmentName).waitFor()
	const persisted = await (await api(taskPath)).json()
	const attachment = persisted.attachments.find((entry) => entry.id === persisted.cover_image_attachment_id)
	assert.equal(attachment?.file?.name, attachmentName)
	assert.deepEqual(await (await api(taskPath + '/attachments/' + attachment.id)).body(), animation)
	await page.locator('.cover:visible').first().scrollIntoViewIfNeeded()
	await assertAnimation('task cover', page.locator('.cover img:visible').first())

	await button(attachmentName).click()
	await assertAnimation('task attachment preview', dialog().locator('img'))
	await dialog().getByRole('button', { name: '关闭', exact: true }).click()

	stage = 'drive'
	await page.goto('/drive')
	const row = page.getByRole('button', { name: attachmentName, exact: true })
	await assertAnimation('Drive thumbnail', row.locator('img'))
	const items = await (await api('/drive/files')).json()
	for (const name of ['avatar.gif', attachmentName]) {
		const original = items.files.find((entry) => entry.file.name === name)
		assert.ok(original, name)
		assert.deepEqual(
			await (await api('/drive/files/' + original.file_id + '/download')).body(),
			animation,
			name,
		)
	}
	stage = 'meal animation'
	await page.goto('/wellness')
	await button('记录午餐').click()
	await page.locator('#wj-editor input[type=file]').setInputFiles(file('animated-meal.gif'))
	await assertAnimation('meal editor', page.locator('.wj-editor-photo img'))
	await button('保存打卡').click()
	// Narrow screens defer off-screen photos until their entry approaches the viewport.
	const lunch = page.locator('.wj-entry[data-kind=lunch]')
	const photo = lunch.locator('.wj-enlarge')
	await lunch.scrollIntoViewIfNeeded()
	await expect(photo).toBeVisible()
	await page.reload()
	await lunch.scrollIntoViewIfNeeded()
	await assertAnimation('saved meal', photo.locator('img'))
	await photo.click()
	await assertAnimation('full meal photo', page.locator('.wj-full-photo'))
	assert.deepEqual(errors, [])
	assert.deepEqual(external, [])
	writeFileSync(join(evidence, 'animation.json'), JSON.stringify(results, null, 2) + '\n')
} catch (error) {
	console.error('Failed animation stage:', stage)
	await page.screenshot({ path: join(evidence, 'failure.png'), timeout: 5000 }).catch(() => {})
	throw error
} finally {
	await transport.dispose()
	await browser.close()
}
