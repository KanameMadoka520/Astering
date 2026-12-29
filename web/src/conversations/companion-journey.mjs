import { expect } from '@playwright/test'
import assert from 'node:assert/strict'
export async function dockJourney(p, shot, name, mobile, base) {
	const chat = new URL(p.url()).searchParams.get('chat')
	assert.ok(chat)
	const go = async (path) => {
		if (mobile) {
			if (new URL(p.url()).pathname === '/ai') {
				await p.getByRole('button', { name: /^(对话历史|Conversation history)$/ }).click()
				await p.locator('.ar-site:visible').click()
			} else await p.locator('[data-open-navigation]:visible').first().click()
		}
		const navigation = p.locator(mobile ? '#mobile-menu[open] nav' : '#rail')
		await navigation
			.locator('a[href="/' + path + '"]')
			.first()
			.click()
		await expect(p).toHaveURL(base + path)
	}
	const draft = '提醒我明天交报告'
	const text = p.locator('.ar-composer textarea')
	await expect(text).toHaveValue(draft)
	await go('drive')
	await p.locator('.ar-open').click()
	const dock = p.locator('.ar-dock')
	await expect(dock).toBeVisible()
	await expect(text).toHaveValue(draft)
	await text.fill('draft · 机密')
	const menu = p.locator('.ar-config[open]')
	await p.locator('.ar-profile').click()
	await menu.locator('select').first().selectOption('plan')
	await menu.locator('button.solid').click()
	const chosen = await p.locator('.ar-profile strong').innerText()
	const same = await text.elementHandle()
	const reset = dock.locator(':scope > header button:has(.lucide-rotate-ccw)')
	const minimize = dock.locator(':scope > header button:has(.lucide-minus)')
	const expand = dock.locator(':scope > header button:has(.lucide-maximize-2)')
	const key = 'astering-floating-arona-layout:v1'
	const geometry = () => p.evaluate((key) => JSON.parse(localStorage.getItem(key)), key)
	if (!mobile) {
		const drag = dock.locator('.ar-handle')
		await drag.press('ArrowLeft')
		await dock.locator('.ar-edge.nw').press('Shift+ArrowLeft')
		const saved = await geometry()
		assert.equal(saved.width, 492)
		assert.deepEqual(Object.keys(saved).sort(), ['height', 'width', 'x', 'y'])
		const start = await drag.boundingBox()
		await p.mouse.move(start.x + 24, start.y + 15)
		await p.mouse.down()
		await p.mouse.move(start.x - 110, start.y + 80, { steps: 5 })
		await p.keyboard.press('Escape')
		await p.mouse.up()
		await expect(dock).toBeVisible()
		assert.deepEqual(await geometry(), saved)
		await reset.click()
		assert.equal(await geometry(), null)
		const edge = dock.locator('.ar-edge.w')
		const e = await edge.boundingBox()
		await p.mouse.move(e.x + 4, e.y + 12)
		await p.mouse.down()
		await p.mouse.move(e.x - 60, e.y + 12, { steps: 4 })
		await p.mouse.up()
		assert.ok((await geometry()).width > 510)
		await reset.click()
	} else {
		await expect(dock.locator('.ar-edge')).toHaveCount(0)
		await p.setViewportSize({ width: 320, height: 415 })
		await expect
			.poll(() => text.evaluate((e) => e.getBoundingClientRect().bottom <= innerHeight + 1))
			.toBe(true)
		await p.setViewportSize({ width: 320, height: 800 })
	}
	// On narrow screens the dock covers the menu. Navigate just as a reader
	// would, then verify the original editor was retained while minimized.
	if (mobile) await minimize.click()
	await go('calendar')
	if (mobile) await p.locator('.ar-open').click()
	assert.equal(await same.evaluate((t) => t.isConnected), true)
	await expect(text).toHaveValue('draft · 机密')
	const overflow = await dock.evaluate((el) =>
		[el.querySelector('.ar-app'), el.querySelector('.ar-desk'), el.querySelector('.ar-composer')].map(
			(e) => e.scrollWidth - e.clientWidth,
		),
	)
	assert.ok(
		overflow.every((x) => x <= 1),
		JSON.stringify(overflow),
	)
	await shot(p, name + '-dock')
	await minimize.click()
	await p.locator('.ar-open').click()
	await expect(text).toHaveValue('draft · 机密')
	await expand.click()
	await p.waitForURL(/ai\?chat=/)
	assert.equal(new URL(p.url()).searchParams.get('chat'), chat)
	await expect(text).toHaveValue('draft · 机密')
	await expect(p.locator('.ar-profile strong')).toHaveText(chosen)
	await text.fill('simulate_wait')
	const calls = []
	p.on('request', (req) => {
		if (req.url().endsWith('/events')) calls.push(req.url())
	})
	await p.locator('.ar-composer .ar-send').click()
	await p.locator('.ar-stop').waitFor()
	await go('drive')
	await p.locator('.ar-open .ar-status.working').waitFor()
	await p.locator('.ar-open .ar-status.unread').waitFor()
	await p.locator('.ar-open').click()
	await expect(dock.locator('.ar-tape')).toContainText('模拟结果 · simulate_wait')
	assert.equal(calls.filter((u) => u.includes(chat)).length, 1)
	await expect(text).toHaveValue('')
	const storage = await p.evaluate(() => JSON.stringify([localStorage, sessionStorage]))
	assert.ok(!storage.includes('draft · 机密') && !storage.includes('simulate_wait'))

	await expect(p).toHaveURL(base + 'drive')
	await shot(p, name + '-dock-chat')
	console.log('dock: resized, cancelled, draft survives navigation, background SSE, unread', name)
	if (!mobile) {
		const path = '**/ai/conversations/' + chat + '/events'
		let empty = 0
		await p.route(path, (route) => {
			empty++
			return route.fulfill({ contentType: 'text/event-stream', body: ': nothing\n\n' })
		})
		try {
			await text.fill('simulate_wait')
			await p.locator('.ar-composer .ar-send').click()
			await p.locator('.ar-stop').waitFor()
			await minimize.click()
			await p.locator('.ar-open .ar-status.unread').waitFor()
			await p.locator('.ar-open').click()
			await expect(dock.locator('.ar-content')).toHaveCount(2)
			assert.ok(empty > 0 && empty <= 4)
			console.log('dock: empty SSE recovered with bounded GET fallback', empty)
		} finally {
			await p.unroute(path)
		}
	}
}
