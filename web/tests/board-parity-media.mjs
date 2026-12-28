import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { chromium, expect } from '@playwright/test'

const {
	LAB_ORIGIN: base, LAB_DATABASE: database, APP_EVIDENCE: folder,
	APP_VERSION: version, BOARD_MEDIA_FIXTURE: raw, BOARD_MEDIA_ONLY_VISIBLE: limit,
	BOARD_MEDIA_COALESCED: coalesced,
	SYNTHETIC_LAB_LOGIN: password,
} = process.env
assert.match(base, /^http:\/\/127\.0\.0\.1:[1-9]\d+$/)
assert.match(database, /^rehearsal_[0-9a-f]{12}_b$/)
assert(password && !process.env.DATABASE_URL)
const { project, view, lane, attachments } = JSON.parse(raw)
assert([project, view, lane].every(Number.isSafeInteger))
const required = new Set(Object.keys(attachments).map(Number))
assert.equal(required.size, 20)
const legacy = version === 'legacy'
const api = base + '/api/v2'
const browser = await chromium.launch({ executablePath: process.env.BROWSER_PATH })
const html = '/projects/' + project + '/' + view
const outside = []

async function actor(width, height, username) {
	const touch = width < 500
	const ctx = await browser.newContext({ viewport: { width, height }, hasTouch: touch, isMobile: touch, serviceWorkers: 'block' })
	await ctx.route('**/*', (route) => {
		if (new URL(route.request().url()).origin === base) return route.continue()
		outside.push('outbound browser request')
		return route.abort()
	})
	const login = await ctx.request.post(api + '/login', { data: { username, password } })
	assert.equal(login.status(), 200)
	const { token } = await login.json()
	const headers = { Authorization: 'Bearer ' + token }
	const owner = await ctx.request.get(api + '/user', { headers })
	const { id } = await owner.json()
	assert(owner.ok() && id > 0)
	const page = await ctx.newPage()
	await page.addInitScript(({ base, token, id }) => {
		localStorage.setItem('API_URL', base)
		if (token) localStorage.setItem('token', token)
		for (const name of ['en', 'auto', 'zh-CN']) localStorage.setItem('astering.ui.person.' + id + '.lang.' + name, 'en')
	}, { base, token: legacy ? token : '', id })
	return { ctx, page, headers }
}

const dims = [
	{ width: 1280, height: 500, username: 'reader' },
	{ width: 390, height: 844, username: 'editor' },
]

function coverRequest(raw) {
	const url = new URL(raw)
	const id = Number(url.pathname.match(/^\/api\/v2\/tasks\/(\d+)\/attachments\/\d+\/preview$/)?.[1])
	return required.has(id) && ['lg', 'xl'].includes(url.searchParams.get('size')) ? id : undefined
}

async function retryVisibleCover(page, track, id) {
	const card = track.locator(`[data-card="${id}"]`)
	const image = card.locator('.cover img')
	const old = await image.getAttribute('src')
	assert(old?.startsWith('blob:'))
	await page.getByRole('button', { name: 'Display settings', exact: true }).click()
	const settings = page.getByRole('dialog', { name: 'Display settings', exact: true })
	const covers = settings.getByRole('checkbox', { name: 'Show covers', exact: true })
	await covers.uncheck()
	await expect(image).toHaveCount(0)
	assert.equal(await page.evaluate(async (src) => {
		try { return (await fetch(src)).ok } catch { return false }
	}, old), false)
	let requests = 0
	await page.route((url) => coverRequest(url.href) === id, (route) => {
		requests++
		return requests === 1 ? route.fulfill({ status: 503, body: '' }) : route.continue()
	})
	await covers.check()
	await settings.getByRole('button', { name: 'Close', exact: true }).click()
	const retry = card.getByRole('button', { name: /Cover unavailable.*Retry/ })
	await expect(retry).toBeVisible()
	await page.screenshot({ path: join(folder, 'cover-retry-1280.png') })
	await retry.click()
	await expect.poll(() => image.evaluate((img) => img.naturalWidth)).toBeGreaterThan(0)
	assert.equal(requests, 2)
	console.log(version, 'hidden cover URL revoked; visible cover 503 requires one explicit successful retry PASS')
}

async function scrollCovers({ width, height, username }) {
	const account = await actor(width, height, username)
	const { ctx, page, headers } = account
	if (!legacy && coalesced === '1') {
		await page.addInitScript(() => {
			const Observer = window.IntersectionObserver
			window.coverBatches = 0
			window.coverLateEntries = 0
			window.IntersectionObserver = class extends Observer {
				constructor(callback, options) {
					super((entries, observer) => {
						const shown = entries.at(-1)
						if (!shown?.target.classList.contains('cover') || shown.intersectionRatio < 0.001) {
							callback(entries, observer)
							return
						}
						window.coverBatches++
						const hidden = { target: shown.target, intersectionRatio: 0, isIntersecting: false }
						callback([hidden, shown], observer)
						if (observer.stopped) {
							window.coverLateEntries++
							callback([shown], observer)
						}
					}, options)
				}
				disconnect() {
					this.stopped = true
					super.disconnect()
				}
			}
		})
	}
	if (width < 500) {
		const cdp = await ctx.newCDPSession(page)
		await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 })
	}
	const loaded = new Map()
	const responses = []
	page.on('request', (request) => {
		const id = coverRequest(request.url())
		if (id !== undefined) loaded.set(id, (loaded.get(id) ?? 0) + 1)
	})
	page.on('response', (response) => {
		if (coverRequest(response.url()) !== undefined) responses.push(response)
	})
	const track = legacy ? page.locator('.kanban .bucket .tasks').first() : page.locator(`[data-viewport="${lane}"]`)
	const rowSelector = legacy ? '.task[data-task-id]' : '[data-card]'
	const recovery = page.getByRole('button', { name: /Reload (this )?page|重新加载/ })
	const started = performance.now()
	await page.goto(base + html)
	await expect(track.or(recovery).filter({ visible: true }).first()).toBeVisible()
	if (await recovery.isVisible()) {
		console.log(version, 'startup reported missing resources; clicked its reload control once')
		await recovery.click()
	}
	try {
		await expect(track.locator(rowSelector).first().locator('img')).toBeVisible()
	} catch (error) {
		await page.screenshot({ path: join(folder, `cover-missing-${width}.png`) })
		throw error
	}
	await expect.poll(() => track.locator(rowSelector).first().locator('img').evaluate((img) => img.naturalWidth)).toBeGreaterThan(0)
	const firstDecodedMs = Math.round(performance.now() - started)
	const pictureState = () => track.evaluate((root, sel) => {
		const viewport = root.getBoundingClientRect()
		return [...root.querySelectorAll(sel)].map((card) => {
			const media = card.querySelector('.cover, img')
			const box = (media ?? card).getBoundingClientRect()
			return {
				id: Number(card.dataset.card ?? card.dataset.taskId),
				visible: box.height > 0 && box.bottom > Math.max(0, viewport.top) && box.top < Math.min(innerHeight, viewport.bottom),
			}
		})
	}, rowSelector)
	const initial = await pictureState()
	const initialRequested = loaded.size
	const visible = initial.filter((entry) => entry.visible)
	const early = [...loaded.keys()].filter((id) => !visible.some((entry) => entry.id === id)).length
	console.log(version, width, 'initial requests', initialRequested, 'visible', visible.length, 'before viewport', early, 'mounted', initial.length, 'first decoded ms', firstDecodedMs)
	assert(initialRequested > 0 && initialRequested < required.size)
	await page.screenshot({ path: join(folder, `cover-start-${width}.png`) })
	const seen = new Set()
	for (let step = 0; step < 60; step++) {
		const current = (await pictureState()).filter((entry) => required.has(entry.id) && entry.visible)
		for (const { id } of current) {
			const image = track.locator(legacy ? `[data-task-id="${id}"] img` : `[data-card="${id}"] img`)
			await expect.poll(() => image.evaluate((img) => img.naturalWidth)).toBeGreaterThan(0)
			seen.add(id)
		}
		const moved = await track.evaluate((node) => {
			const prior = node.scrollTop
			node.scrollTop += node.clientHeight * 0.62
			return node.scrollTop > prior
		})
		if (!moved) break
		await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))))
	}
	await page.screenshot({ path: join(folder, `cover-end-${width}.png`) })
	assert.deepEqual(seen, required)
	assert.deepEqual(new Set(loaded.keys()), required)
	assert.equal([...loaded.values()].reduce((total, count) => total + count, 0), required.size)
	if (!legacy && coalesced === '1') {
		const [batches, late] = await page.evaluate(() => [window.coverBatches, window.coverLateEntries])
		assert(batches >= required.size && late >= required.size)
		console.log(version, width, 'batched visibility records and a late callback still request each cover once PASS')
	}
	await writeFile(join(folder, `cover-requests-${width}.json`), JSON.stringify({ width, height, initialRequested,
		initialVisible: visible.length, initialOffscreen: early, initialMounted: initial.length, unique: loaded.size, firstDecodedMs }, null, 2))
	if (!legacy && limit === '1') assert.equal(early, 0, 'cover requests for cards outside the initial scroll viewport')
	if (!legacy) {
		assert(responses.length > 0)
		for (const response of responses) assert.match(await response.headerValue('cache-control') ?? '', /private.*no-cache/)
		if (width === 1280) {
			const visible = (await pictureState()).find((entry) => required.has(entry.id) && entry.visible)
			assert(visible)
			await retryVisibleCover(page, track, visible.id)
		}
	}
	console.log(version, width, 'all visible covers decoded on forward scroll and exactly 20 preview requests PASS')
	return { ctx, page, headers, track, username }
}

try {
	for (const dimension of dims) {
		const result = await scrollCovers(dimension)
		if (result.username === 'editor') {
			const owner = await actor(1280, 500, 'reader')
			const denied = await owner.ctx.request.delete(api + `/projects/${project}/users/editor`, { headers: owner.headers })
			assert.equal(denied.status(), 204)
			const task = [...required][0]
			const preview = await result.ctx.request.get(api + `/tasks/${task}/attachments/${attachments[task]}/preview?size=lg`, { headers: result.headers })
			assert([403, 404].includes(preview.status()))
			await result.page.reload()
			await expect(result.track.locator('img')).toHaveCount(0)
			await owner.ctx.close()
			console.log(version, 'revoked reader receives no cover bytes and old images clear after a real browser reload PASS')
		}
		await result.ctx.close()
	}
	assert.deepEqual(outside, [])
} finally {
	await browser.close()
}
