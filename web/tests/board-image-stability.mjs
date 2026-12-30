import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { account, base, expect, folder, launch } from './notebook-fixture.mjs'

const width = Number(process.env.BOARD_WIDTH)
const engine = process.env.ENGINE
const browser = await launch()
const context = await browser.newContext({
	locale: 'en',
	viewport: { width, height: 900 },
	hasTouch: width < 600,
	isMobile: width < 600 && engine !== 'firefox',
})
const page = await context.newPage()
page.setDefaultTimeout(10000)
const errors = []
const requests = []
page.on('pageerror', (err) => errors.push(err.name))
// page.route and context.route disable the browser cache. Observe real traffic.
page.on('request', (request) => {
	const url = new URL(request.url())
	if (url.origin !== base && !['data:', 'blob:'].includes(url.protocol)) errors.push('external request')
	if (/\/(background|preview)$/.test(url.pathname)) requests.push(url.pathname)
})

const picture = readFileSync('tests/fixtures/image.jpg')
const blue = readFileSync('tests/fixtures/image-blue.png')
const api = base + '/api/v2'
const background = 'img.project-backdrop'
const body = 'dialog.detail[open] .description .task-image img'
const checklist =
	'<ul data-type="taskList"><li data-type="taskItem" data-checked="false">' +
	'<label><input type="checkbox"><span></span></label><div><p>Observation</p></div></li></ul>'

async function seed() {
	const { credentials, call } = await account()
	const login = await context.request.post(api + '/login', { data: credentials })
	assert.equal(login.status(), 200)
	const headers = { Authorization: 'Bearer ' + (await login.json()).token }
	const project = await call('/projects', { title: 'Image stability' }, { status: 201 })
	const path = '/projects/' + project.id
	const view = (await call(path)).views.find((v) => v.view_kind === 'kanban')
	const upload = async (buffer, destination = path) => {
		const png = buffer === blue
		const response = await context.request.put(api + destination + '/backgrounds/upload', {
			headers: { ...headers, 'X-Vikunja-Image-Mode': 'original' },
			multipart: {
				background: {
					name: png ? 'blue.png' : 'photo.jpg',
					mimeType: png ? 'image/png' : 'image/jpeg',
					buffer,
				},
			},
		})
		assert.equal(response.status(), 200)
	}
	await upload(picture)
	const tasks = []
	for (let i = 1; i <= 20; i++) {
		const task = await call(
			path + '/tasks',
			{ title: 'Station ' + i, bucket_id: view.default_bucket_id },
			{ status: 201 },
		)
		const taskPath = '/tasks/' + task.id
		const response = await context.request.post(api + taskPath + '/attachments', {
			headers,
			multipart: { files: { name: 'map.png', mimeType: 'image/png', buffer: blue } },
		})
		assert.ok([200, 201].includes(response.status()))
		const attachment = (await response.json()).success[0].id
		const image = '/api/v2' + taskPath + '/attachments/' + attachment
		const data = [{ op: 'replace', path: '/cover_image_attachment_id', value: attachment }]
		if (i === 20)
			data.push({
				op: 'replace',
				path: '/description',
				value: checklist + '<p><img src="' + image + '" alt="Map"></p>',
			})
		const patch = await context.request.patch(api + taskPath, {
			headers: { ...headers, 'Content-Type': 'application/json-patch+json' },
			data,
		})
		assert.equal(patch.status(), 200)
		tasks.unshift(task.id)
	}
	return { path, view, tasks, upload, call }
}

const cover = (id) => '[data-card="' + id + '"] .cover img'
const loaded = (selector) =>
	page.waitForFunction((selector) => {
		const img = document.querySelector(selector)
		return img?.complete && img.naturalWidth > 0
	}, selector)
const focus = async (path) => {
	const response = page.waitForResponse(api + path + '/background')
	await page.evaluate(() => {
		for (let i = 0; i < 3; i++) window.dispatchEvent(new Event('focus'))
	})
	// Firefox exposes 304 here, Chromium reports the fulfilled Fetch status.
	const status = (await response).status()
	assert.ok([200, 304].includes(status), 'background status ' + status)
}

async function stable(name, selectors, action) {
	const start = requests.length
	await page.evaluate((selectors) => {
		const nodes = selectors.map((s) => document.querySelector(s))
		const urls = nodes.map((node) => node.src)
		const sample = (window.sample = { frames: 0, missing: 0, replaced: 0 })
		const check = () => {
			sample.frames++
			selectors.forEach((s, i) => {
				const image = document.querySelector(s)
				if (!image?.complete || !image.naturalWidth) sample.missing++
				if (image !== nodes[i] || image?.src !== urls[i]) sample.replaced++
			})
			window.frame = requestAnimationFrame(check)
		}
		check()
	}, selectors)
	await action()
	// Include any observer/paint after the last operation and a delayed revalidation.
	await page.waitForTimeout(360)
	const stats = await page.evaluate(() => {
		cancelAnimationFrame(window.frame)
		return window.sample
	})
	const reads = requests.slice(start)
	console.log(JSON.stringify({ name, ...stats, reads }))
	assert.ok(stats.frames > 1)
	assert.equal(stats.missing, 0, name + ' blank frames')
	assert.equal(stats.replaced, 0, name + ' replaced image')
	assert.equal(reads.filter((s) => s.endsWith('/preview')).length, 0, name + ' preview downloads')
	return reads
}

try {
	const { path, view, tasks, upload, call } = await seed()
	const id = tasks[0]
	const above = [background, cover(id)]
	const previews = []
	if (engine === 'chromium') {
		const cdp = await context.newCDPSession(page)
		await cdp.send('Network.enable')
		const ids = new Set()
		cdp.on('Network.requestWillBeSent', ({ requestId, request }) => {
			if (new URL(request.url).pathname.endsWith('/preview')) ids.add(requestId)
		})
		cdp.on('Network.responseReceivedExtraInfo', ({ requestId, statusCode }) => {
			if (ids.has(requestId)) previews.push(statusCode)
		})
		await cdp.send('Network.emulateNetworkConditions', {
			offline: false,
			latency: 100,
			downloadThroughput: -1,
			uploadThroughput: -1,
		})
	}
	await page.goto(base + path + '/' + view.id)
	await Promise.all(above.map(loaded))
	await page.waitForTimeout(360)
	assert.ok(
		!requests.some((s) => s.includes('/tasks/' + tasks.at(-1) + '/')),
		'No eager loading of unseen cards',
	)
	const reads = await stable('focus', above, () => focus(path))
	assert.deepEqual(reads, ['/api/v2' + path + '/background'])
	await stable('favorite', above, async () => {
		const star = page.locator('.ba-star')
		if (await star.isVisible()) await star.click()
		else {
			await page.locator('.ba-title .ba-project').first().click()
			const dialog = page.locator('dialog[open]').last()
			await dialog.getByRole('button', { name: /favorite/i }).click()
			if (await dialog.isVisible()) await page.keyboard.press('Escape')
		}
		await expect(star).toHaveAttribute('aria-pressed', 'true')
	})
	const checkbox = page.locator('dialog.detail[open] .description input[type=checkbox]').first()
	await stable('detail', above, async () => {
		await page
			.locator('[data-open="' + id + '"]')
			.first()
			.click()
		await checkbox.scrollIntoViewIfNeeded()
		await loaded(body)
	})
	await stable('checklist', [body, ...above], async () => {
		await checkbox.click()
		await expect(checkbox).toBeChecked()
	})
	await stable('close', above, async () => {
		await page.keyboard.press('Escape')
		await expect(page.locator('dialog.detail[open]')).toHaveCount(0)
	})
	if (width < 600) {
		const lanes = page.locator('.ba-rail button')
		const scrollX = () => page.locator('.ba-track').evaluate((el) => el.scrollLeft)
		await lanes.last().click()
		await expect.poll(scrollX).toBeGreaterThan(width)
		await stable('return to lane', above, async () => {
			await lanes.first().click()
			await expect.poll(scrollX).toBeLessThan(2)
		})
	}
	const scroller = page.locator('[data-viewport="' + view.default_bucket_id + '"]')
	// Newly measured cards can extend the estimated scroll height.
	await expect
		.poll(() =>
			scroller.evaluate((el, id) => {
				el.scrollTop = el.scrollHeight
				return !!el.querySelector('[data-card="' + id + '"] .cover img')
			}, tasks.at(-1)),
		)
		.toBe(true)
	await loaded(cover(tasks.at(-1)))
	await stable('scroll back', above, () =>
		scroller.evaluate((el) => {
			el.scrollTop = 0
		}),
	)
	// Leaving the page entirely should require a fresh authorized read. On
	// Chromium we can also check the actual wire response behind Fetch's 200.
	const before = previews.length
	await page.reload()
	await loaded(cover(id))
	await loaded(background)
	if (engine === 'chromium') {
		await expect.poll(() => previews.slice(before)).toContain(304)
		assert.ok(previews.slice(before).every((code) => code === 304))
		console.log(JSON.stringify({ reload: previews.slice(before) }))
	}
	await upload(blue)
	await focus(path)
	await expect.poll(() => page.locator(background).evaluate((img) => img.naturalWidth)).toBe(200)
	if (width === 1440) {
		for (let i = 0; i < 30; i++) {
			const project = await call('/projects', { title: 'Grid ' + i }, { status: 201 })
			await upload(blue, '/projects/' + project.id)
		}
		await page.goto(base + '/projects')
		const cards = page.locator('.catalog .layout-options button').last()
		if ((await cards.getAttribute('aria-pressed')) !== 'true') await cards.click()
		const catalog = page.locator('section.catalog')
		await loaded('.card-cover img')
		const id = await page.locator('.card-cover:has(img)').first().getAttribute('data-cover')
		const first = '.card-cover[data-cover="' + id + '"] img'
		await loaded(first)
		await catalog.evaluate((el) => {
			el.scrollTop = 500
		})
		await page.waitForTimeout(500)
		await stable('catalog return', [first], () =>
			catalog.evaluate((el) => {
				el.scrollTop = 0
			}),
		)
	}
	assert.deepEqual(errors, [])
	await page.screenshot({ path: folder + '/' + width + '.png' })
} catch (error) {
	await page.screenshot({ path: folder + '/' + width + '-error.png' }).catch(() => {})
	throw error
} finally {
	await browser.close()
}
