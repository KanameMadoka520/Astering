import { expect } from '@playwright/test'
import assert from 'node:assert/strict'

// This hook observes the committed DOM only. The local Rust model emits
// synthetic deltas and the real session, SSE decoder and router consume them.
export async function tape(p, shot, name) {
	await p.locator('.ar-bar button:has(.lucide-plus)').click()
	await p.locator('.ar-modal[open] input').fill('Station · ' + name)
	await p.locator('.ar-modal[open] form button').click()
	await expect(p.locator('.ar-title')).toContainText('Station · ' + name)
	const box = p.locator('.ar-composer textarea')
	await box.fill('simulate_tape')
	const samples = process.env.ENGINE === 'chromium' ? await p.context().newCDPSession(p) : null
	if (samples) {
		await samples.send('Profiler.enable')
		await samples.send('Profiler.setSamplingInterval', { interval: 1000 })
		await samples.send('Profiler.start')
	}
	await p.locator('.ar-send').click()
	const root = p.locator('.ar-content').last()
	await expect(root.locator('h2')).toHaveText('Coastal record')
	await root.evaluate((el) => {
		const times = []
		let prior = performance.now()
		let raf
		const frame = (now) => {
			if (now > prior) times.push(now - prior)
			prior = now
			raf = requestAnimationFrame(frame)
		}
		raf = requestAnimationFrame(frame)
		// Choose a stable, earlier paragraph while later content is streaming.
		const title = el.querySelector('h2')
		const r = document.createRange()
		r.selectNodeContents(title)
		const sel = document.getSelection()
		sel.removeAllRanges()
		sel.addRange(r)
		let elements = 0
		let events = 0
		let firstRow
		let firstCode
		let start = 0
		const watch = new MutationObserver((rows) => {
			events += 1
			for (const row of rows)
				for (const node of row.addedNodes)
					if (node.nodeType === 1) elements += 1 + node.querySelectorAll('*').length
			const table = el.querySelector('table')
			if (!firstRow && table?.querySelector('tbody > tr')) {
				firstRow = table.querySelector('tbody > tr')
				if (table.clientWidth < table.scrollWidth) {
					table.scrollLeft = 51
					start = table.scrollLeft
				}
			}
			firstCode ??= el.querySelector('pre > code')
		})
		watch.observe(el, { subtree: true, childList: true, characterData: true })
		window.tapeResult = () => {
			watch.disconnect()
			cancelAnimationFrame(raf)
			const p95 = (values) => [...values].sort((a, b) => a - b)[Math.floor(values.length * 0.95)]
			const table = el.querySelector('table')
			return {
				events,
				elements,
				nodes: el.querySelectorAll('*').length,
				unchanged: title === el.querySelector('h2'),
				readable: sel.toString().trim() === 'Coastal record',
				row: firstRow === table?.querySelector('tbody > tr'),
				code: firstCode === el.querySelector('pre > code'),
				scroll: !start || Math.abs(start - table.scrollLeft) < 1,
				p95: Math.round(p95(times)),
				gaps: times.filter((n) => n > 50).length,
			}
		}
	})
	await expect(root.locator('table tbody tr').last()).toContainText('sample', { timeout: 18000 })
	await expect(root.locator('pre > code')).toContainText('row32', { timeout: 18000 })
	await expect(root).toContainText('Stream complete', { timeout: 18000 })
	await expect(p.locator('.ar-byline b')).toHaveCount(0, { timeout: 18000 })
	const metrics = await p.evaluate(() => window.tapeResult())
	if (samples) {
		const { profile } = await samples.send('Profiler.stop')
		await samples.detach()
		const frames = new Map(profile.nodes.map((node) => [node.id, node.callFrame.functionName]))
		const idle = new Set(['(idle)', '(program)'])
		metrics.samples = profile.samples.length
		metrics.activeSamples = profile.samples.filter((id) => !idle.has(frames.get(id))).length
	}
	console.log('stream', name, JSON.stringify(metrics))
	assert.ok(metrics.events > 20)
	await expect(root.locator('pre > code')).toContainText("const row63 = '<img src=x>")
	await expect(root.locator('img,script,iframe,style')).toHaveCount(0)
	await expect(root.locator('table tbody tr')).toHaveCount(60)
	await expect(root.locator('h3')).toHaveCount(28)
	await expect(root.locator('a[href="https://example.test/shore"]')).toHaveAttribute('target', '_blank')
	if (process.env.ASTERING_TAPE_BASELINE !== '1') {
		for (const field of ['unchanged', 'readable', 'row', 'code', 'scroll'])
			assert.equal(metrics[field], true, field)
		assert.ok(metrics.elements < metrics.nodes * 4)
	}
	await p.evaluate(() => document.getSelection()?.removeAllRanges())
	await root.locator('table').scrollIntoViewIfNeeded()
	await shot(p, name + '-table')
}
