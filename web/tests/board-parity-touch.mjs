import assert from 'node:assert/strict'
import { join } from 'node:path'
import { expect as playwrightExpect } from '@playwright/test'
import { base, api, account, browser, project, errors, folder } from './ui-parity-context.mjs'

const expect = playwrightExpect.configure({ timeout: 15000 })

async function request(actor, path, data, method = data ? 'POST' : 'GET') {
	const headers = { ...actor.headers }
	if (method === 'PATCH') headers['Content-Type'] = 'application/merge-patch+json'
	const response = await actor.ctx.request.fetch(api + path, { method, data, headers })
	assert(response.ok(), `${method} ${path}: ${response.status()}`)
	return response.json()
}

async function exercise(owner, setup, width) {
	const { p, ctx } = owner
	const { projectPath, view, source, destination, crowded, task, anchor } = setup
	const board = projectPath + '/views/' + view.id
	const url = base + projectPath + '/' + view.id
	const mutations = []
	p.on('request', (request) => {
		const path = new URL(request.url()).pathname
		if (path.startsWith('/api/v2' + board) && request.method() !== 'GET') mutations.push({ path, method: request.method() })
	})
	const cdp = await ctx.newCDPSession(p)
	await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 })
	await p.emulateMedia({ reducedMotion: 'reduce' })
	await p.goto(url)
	const boardRoot = p.locator('[data-board]')
	const track = p.locator('[data-track]')
	const marker = p.locator('.ba-drop')
	const lane = (id) => track.locator(`[data-lane="${id}"]`)
	const card = (id, task = setup.task.id) => lane(id).locator(`[data-open="${task}"]`)
	const handle = (id) => lane(id).locator(`[data-move="${task.id}"]`)
	const native = (type, point) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: point ? [point] : [] })
	const center = async (target) => {
		const box = await target.boundingBox()
		assert(box)
		return { x: box.x + box.width / 2, y: box.y + box.height / 2 }
	}
	const trusted = []
	await p.exposeFunction('trustedTouch', (event) => trusted.push(event))
	await p.evaluate(() => {
		for (const name of ['pointerdown', 'pointerup', 'pointercancel']) {
			window.addEventListener(name, (event) => {
				if (event.pointerType === 'touch') void window.trustedTouch({ name, trusted: event.isTrusted })
			}, { passive: true })
		}
	})
	const membership = async () => (await request(owner, board + '/buckets/tasks')).items
	const inLane = (items, id) => items.find((item) => item.id === id).tasks.map((item) => item.id)
	const checkout = await membership()
	assert(inLane(checkout, source.id).includes(task.id))
	assert(!inLane(checkout, destination.id).includes(task.id))
	assert(!inLane(checkout, crowded.id).includes(task.id))

	async function approach(from, to) {
		await expect(handle(from.id)).toBeInViewport()
		const start = await center(handle(from.id))
		const root = await track.boundingBox()
		assert(root)
		const fromLeft = await track.evaluate((node) => node.scrollLeft)
		await native('touchStart', start)
		await native('touchMove', { x: root.x + root.width - 8, y: start.y + 22 })
		await expect(boardRoot).toHaveClass(/\bdragging\b/)
		const point = await p.waitForFunction(({ target, fromLeft }) => {
			const column = document.querySelector(`[data-viewport="${target}"]`)
			const track = column?.closest('[data-track]')
			if (!track || track.scrollLeft <= fromLeft + 60) return null
			const root = track.getBoundingClientRect()
			const clip = column.getBoundingClientRect()
			const left = Math.max(root.left + 50, clip.left + 12)
			const right = Math.min(root.right - 50, clip.right - 12)
			if (right - left < 60) return null
			return { x: (left + right) / 2, y: clip.top + 26 }
		}, { target: to.id, fromLeft })
		await native('touchMove', await point.jsonValue())
	}

	try {
		await approach(source, destination)
		await expect(marker).toBeVisible()
		await p.screenshot({ path: join(folder, `touch-drop-marker-${width}.png`) })
		await native('touchEnd')
		await expect(marker).toHaveCount(0)
		await expect(card(destination.id)).toBeInViewport()
		await expect(card(source.id)).toHaveCount(0)
		await expect.poll(async () => inLane(await membership(), destination.id).includes(task.id)).toBe(true)
		assert.deepEqual(inLane(await membership(), destination.id).slice(0, 2), [task.id, anchor.id])
		assert.equal((await request(owner, '/tasks/' + task.id)).done, false)
		assert.equal(mutations.length, 1)
		assert.equal(mutations[0].method, 'PUT')
		assert.equal(mutations[0].path, `/api/v2${board}/buckets/${destination.id}/tasks`)
		await p.screenshot({ path: join(folder, `touch-drop-stored-${width}.png`) })

		const from = await center(handle(destination.id))
		await native('touchStart', from)
		await native('touchMove', { x: from.x - 25, y: from.y + 26 })
		await expect(boardRoot).toHaveClass(/\bdragging\b/)
		await native('touchCancel')
		await expect(boardRoot).not.toHaveClass(/\bdragging\b/)
		await expect(marker).toHaveCount(0)
		assert.equal(mutations.length, 1)

		await approach(destination, crowded)
		const hint = p.locator('.ba-preview').filter({ hasText: /full|已满/iu })
		await expect(hint).toBeVisible()
		await expect(marker).toHaveCount(0)
		await p.screenshot({ path: join(folder, `touch-drop-full-${width}.png`) })
		await native('touchEnd')
		assert.equal(mutations.length, 1)
		await expect(p.locator('dialog[open]')).toHaveCount(0)
		await expect(p).toHaveURL(url)
		assert(!inLane(await membership(), crowded.id).includes(task.id))
		assert(inLane(await membership(), destination.id).includes(task.id))
		assert(trusted.some(({ name }) => name === 'pointerup') && trusted.some(({ name }) => name === 'pointercancel'))
		assert(trusted.every((event) => event.trusted))
		console.log(width, 'trusted touch edge scroll, exact drop, cancellation, full-lane guard and one real write PASS')
	} catch (error) {
		console.error(width, 'touch board state', await p.evaluate(({ source, task }) => {
			const track = document.querySelector('[data-track]')
			const active = track?.querySelector('[data-lane].active')
			const lane = track?.querySelector(`[data-lane="${source}"]`)
			return {
				hasTrack: !!track,
				scrollLeft: track?.scrollLeft,
				active: active?.dataset.lane,
				sourceLane: !!lane,
				sourceFolded: !!lane?.classList.contains('folded'),
				sourceCards: lane?.querySelectorAll('[data-open]').length,
				sourceCard: !!lane?.querySelector(`[data-open="${task}"]`),
				sourceHandle: !!lane?.querySelector(`[data-move="${task}"]`),
				tour: !!document.querySelector('[data-tour], [data-guide]'),
			}
		}, { source: source.id, task: task.id }))
		await p.screenshot({ path: join(folder, `touch-failed-${width}.png`) }).catch(() => undefined)
		throw error
	} finally {
		await native('touchCancel').catch(() => undefined)
		await cdp.detach()
	}
}

try {
	for (const width of [390, 320]) {
		const owner = await account(width, 'mapper')
		const id = width === 390 ? project : (await request(owner, '/projects', { title: 'Board touch alternate' })).id
		const projectPath = '/projects/' + id
		const details = await request(owner, projectPath)
		const view = details.views.find(({ view_kind }) => view_kind === 'kanban')
		const buckets = projectPath + '/views/' + view.id + '/buckets'
		const { items } = await request(owner, buckets)
		const source = items.find(({ id }) => id === view.default_bucket_id)
		const destination = await request(owner, buckets, { title: 'Touch review ' + width, position: source.position + 1 })
		const crowded = await request(owner, buckets, { title: 'Touch capacity ' + width, position: source.position + 2, limit: 1 })
		const create = (column, title) => request(owner, projectPath + '/tasks', { bucket_id: column.id, title })
		const task = await create(source, 'Drag through this board ' + width)
		const anchor = await create(destination, 'Review starts here ' + width)
		await create(crowded, 'Space already occupied ' + width)
		await exercise(owner, { projectPath, view, source, destination, crowded, task, anchor }, width)
		await owner.ctx.close()
	}
	assert.deepEqual(errors, [])
} finally {
	await browser.close()
}
