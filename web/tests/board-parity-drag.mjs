import { base, api, account, browser, project, errors, folder } from './ui-parity-context.mjs'
import { expect as playwrightExpect } from '@playwright/test'
import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'

const expect = playwrightExpect.configure({ timeout: 15000 })
const percent = (xs, p) => [...xs].sort((a, b) => a - b)[Math.ceil(xs.length * p) - 1]
const origin = '/projects/' + project

async function run(width) {
	const mobile = width === 390
	const { p, ctx, headers } = await account(width, 'mapper', mobile ? 844 : 1100)
	const cdp = await ctx.newCDPSession(p)
	if (mobile) await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 })
	const res = await ctx.request.get(api + origin, { headers })
	assert.equal(res.status(), 200)
	const { views } = await res.json()
	const view = views.find(({ view_kind }) => view_kind === 'kanban')
	const writes = []
	p.on('request', (request) => {
		const path = new URL(request.url()).pathname
		if (/^\/api\/v2\/(?:projects|tasks)\//.test(path) && request.method() !== 'GET') writes.push(request.method())
	})
	p.on('requestfailed', (request) => {
		if (['stylesheet', 'script', 'document'].includes(request.resourceType()))
			console.log('Resource load failure', width, request.resourceType(), request.failure()?.errorText)
	})
	await p.emulateMedia({ reducedMotion: 'reduce' })
	await p.goto(base + origin + '/' + view.id)
	const lanes = p.locator('[data-track] [data-lane]')
	await expect(lanes).toHaveCount(30)
	const lane = lanes.first()
	await expect(lane.locator('[data-move]').first()).toBeVisible()
	await p.getByRole('button', { name: 'Display settings', exact: true }).click()
	await p.getByRole('checkbox', { name: 'Compact layout' }).check()
	await p.locator('dialog[open]').getByRole('button', { name: 'Close', exact: true }).click()
	await expect(lane.getByText(/^Loaded 25\//)).toBeVisible()
	await p.evaluate(() => {
		const original = Element.prototype.getBoundingClientRect
		window.dragSample = null
		Element.prototype.getBoundingClientRect = function () {
			if (window.dragSample && this.hasAttribute('data-row')) window.dragSample.reads++
			return original.call(this)
		}
		window.addEventListener('pointermove', (event) => {
			if (!window.dragSample) return
			window.dragSample.trusted &&= event.isTrusted
			const sent = event.timeStamp
			requestAnimationFrame(() => window.dragSample?.frames.push(performance.now() - sent))
		}, { passive: true })
	})
	const start = async ({ x, y }) => {
		if (mobile) await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] })
		else {
			await p.mouse.move(x, y)
			await p.mouse.down()
		}
	}
	const move = async ({ x, y }) => {
		if (mobile) await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y }] })
		else await p.mouse.move(x, y)
	}
	const cancel = async () => {
		if (mobile) await cdp.send('Input.dispatchTouchEvent', { type: 'touchCancel', touchPoints: [] })
		else {
			await p.keyboard.press('Escape')
			await p.mouse.up()
		}
	}
	const sample = async (evidence) => {
		const { handle, targets } = await lane.evaluate((node) => {
			const viewport = node.querySelector('[data-viewport]')
			const clip = viewport.getBoundingClientRect()
			const handle = viewport.querySelector('[data-row="0"] [data-move]').getBoundingClientRect()
			const x = clip.left + 130
			const targets = Array.from(viewport.querySelectorAll('[data-row]')).slice(1).flatMap((row) => {
				const bounds = row.getBoundingClientRect()
				const after = row.nextElementSibling?.getBoundingClientRect().top ?? bounds.bottom
				const index = Number(row.dataset.row)
				return [index > 1 && [bounds.top + bounds.height / 4, bounds.top], [bounds.top + bounds.height * .75, after]]
					.filter((point) => point && point[0] >= clip.top + 44 && point[0] <= clip.bottom - 44)
					.map(([y, anchor]) => ({ x, y, anchorY: Math.min(clip.bottom - 3, Math.max(clip.top + 3, anchor)) }))
			})
			return { handle: { x: handle.x + handle.width / 2, y: handle.y + handle.height / 2 }, targets }
		})
		assert.ok(targets.length >= (mobile ? 2 : 4), 'compact column targets at ' + width + ': ' + targets.length)
		await start(handle)
		try {
			await p.evaluate(() => (window.dragSample = { reads: 0, trusted: true, frames: [] }))
			const sweep = [...targets, ...targets.slice(0, -1).reverse()]
			for (const [index, target] of sweep.entries()) {
				await move(target)
				await p.waitForFunction(({ anchorY, index }) => {
					const mark = document.querySelector('.ba-drop')
					return window.dragSample.frames.length > index && mark &&
						Math.abs(new DOMMatrixReadOnly(getComputedStyle(mark).transform).m42 - anchorY) < 1
				}, { anchorY: target.anchorY, index })
			}
			const result = await p.evaluate(() => {
				const result = window.dragSample
				window.dragSample = null
				return result
			})
			assert.equal(result.trusted, true)
			assert.ok(result.frames.length >= targets.length)
			if (evidence) await p.screenshot({ path: join(folder, 'drag-' + width + '.png') })
			return result
		} finally {
			await cancel()
			await expect(p.locator('.ba-drop')).toHaveCount(0)
		}
	}
	await sample(false)
	const rows = []
	for (let i = 0; i < 5; i++) rows.push(await sample(i === 4))
	const frames = rows.flatMap(({ frames }) => frames)
	assert.deepEqual(writes, [])
	await ctx.close()
	return {
		width, cpu: mobile ? 4 : 1, engine: browser.version(), samples: frames.length,
		geometryReads: rows.reduce((total, { reads }) => total + reads, 0),
		p50: percent(frames, .5), p95: percent(frames, .95),
	}
}

try {
	const results = []
	for (const width of [1366, 390]) results.push(await run(width))
	assert.deepEqual(errors, [])
	await writeFile(join(folder, 'results.json'), JSON.stringify(results, null, 2))
	console.log(JSON.stringify(results))
} finally {
	await browser.close()
}
