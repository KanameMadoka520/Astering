import { base, api, account, browser, project, errors, folder, engine } from './ui-parity-context.mjs'
import { expect } from '@playwright/test'
import assert from 'node:assert/strict'
async function run(width, height, timezone) {
	const mobile = width < 500,
		zh = width === 320
	const { ctx, p, headers } = await account(width, 'mapper', height)
	const saveSettings = async (data) => {
		const result = await ctx.request.patch(api + '/user/settings/general', {
			headers: { ...headers, 'Content-Type': 'application/merge-patch+json' },
			data,
		})
		assert.ok(result.ok(), String(result.status()))
	}
	await saveSettings({ timezone, week_start: zh ? 1 : 0, frontend_settings: { default_due_time: null } })
	const data = {
		title: 'Delivery window ' + width,
		description: '<p>Checkpoint on a long route</p>'.repeat(60),
	}
	const created = await ctx.request.post(api + '/projects/' + project + '/tasks', { headers, data })
	assert.equal(created.status(), 201)
	const task = await created.json(),
		path = '/tasks/' + task.id
	const read = async () => {
		const r = await ctx.request.get(api + path, { headers })
		assert.ok(r.ok())
		return r.json()
	}
	const local = (value) => {
		const fields = Object.fromEntries(
			new Intl.DateTimeFormat('en', {
				timeZone: timezone,
				year: 'numeric',
				month: '2-digit',
				day: '2-digit',
				hour: '2-digit',
				minute: '2-digit',
				second: '2-digit',
				hourCycle: 'h23',
			})
				.formatToParts(new Date(value))
				.map((p) => [p.type, p.value]),
		)
		return `${fields.year}-${fields.month}-${fields.day} ${fields.hour}:${fields.minute}:${fields.second}`
	}
	const shiftDay = (date, days) =>
		new Date(Date.parse(date + 'T00:00:00Z') + days * 86_400_000).toISOString().slice(0, 10)
	const today = local(Date.now()).slice(0, 10),
		tomorrow = shiftDay(today, 1)
	const press = (l) => (mobile ? l.tap() : l.click())
	const trigger = p.getByRole('button', { name: zh ? '截止日期' : 'Due date', exact: true })
	const sheet = p.getByRole('dialog', { name: zh ? '截止日期' : 'Due date', exact: true })
	const day = (s) => sheet.locator('[data-date="' + s + '"]')
	const tomorrowShortcut = sheet.getByRole('button', { name: zh ? '明天' : 'Tomorrow', exact: true })
	const setTime = sheet.getByRole('button', { name: zh ? '设置时刻' : 'Set time', exact: true })
	const time = sheet.locator('input[type="time"]')
	const scroll = p.locator('dialog.detail .content').first()
	const offset = () => scroll.evaluate((node) => node.scrollTop)
	await p.goto(base + path)
	await expect(trigger).toBeEnabled({ timeout: 15000 })
	await expect
		.poll(() => scroll.evaluate((node) => node.scrollHeight - node.clientHeight))
		.toBeGreaterThan(480)
	await press(trigger)
	await expect(sheet).toBeVisible()
	await expect(day(tomorrow)).toBeVisible()
	await expect(sheet.getByRole('button', { name: zh ? '今天' : 'Today' })).not.toBeFocused()
	const box = await sheet.boundingBox()
	if (mobile) assert.ok(Math.abs(height - (box.y + box.height)) < 2)
	assert.ok(box.y > 10 && box.x >= 0 && box.x + box.width <= width + 1)
	await p.screenshot({ path: folder + '/open-' + width + '.png' })
	const before = await offset()
	// Playwright has no mobile WebKit wheel input. Test cancellation directly
	// in that mode, and use real wheel input on desktop WebKit and Chromium.
	const touchOnly = mobile && engine === 'webkit'
	const gesture = (target) =>
		target.evaluate((el) => el.dispatchEvent(new Event('touchmove', { bubbles: true, cancelable: true })))
	if (touchOnly) assert.equal(await gesture(sheet), false)
	else {
		await p.mouse.move(10, 8)
		await p.mouse.wheel(0, 380)
	}
	await p.waitForTimeout(220)
	assert.equal(await offset(), before)
	if (mobile) await day(tomorrow).tap()
	else {
		await day(today).focus()
		await day(today).press('ArrowRight')
		await expect(day(tomorrow)).toBeFocused()
		await day(tomorrow).press('Enter')
	}
	await expect(day(tomorrow)).toHaveAttribute('aria-pressed', 'true')
	await expect(sheet.getByRole('status')).toHaveText(zh ? '已保存' : 'Saved')
	assert.equal(local((await read()).due_date), tomorrow + ' 12:00:00')
	if (mobile) await p.touchscreen.tap(10, 8)
	else await p.keyboard.press('Escape')
	await expect(sheet).toHaveCount(0)
	await expect(trigger)
		.toBeFocused()
		.catch(async (e) => {
			console.log(
				'focus after close',
				await p.evaluate(() => [document.activeElement?.tagName, document.activeElement?.className]),
			)
			throw e
		})
	if (touchOnly) {
		assert.equal(await gesture(scroll), true)
		await scroll.evaluate((el) => el.scrollBy(0, 380))
		console.log(engine, width, 'mobile touchmove cancellation, then programmatic scroll')
	} else {
		const rect = await scroll.boundingBox()
		await p.mouse.move(rect.x + rect.width / 2, rect.y + Math.min(140, rect.height / 2))
		await p.mouse.wheel(0, 380)
	}
	await expect.poll(offset).toBeGreaterThan(before)
	await p.reload()
	await press(trigger)
	await expect(day(tomorrow)).toHaveAttribute('aria-pressed', 'true')
	await press(sheet.getByRole('button', { name: zh ? '清除日期' : 'Clear date' }))
	await expect(day(tomorrow)).toHaveAttribute('aria-pressed', 'false')
	await expect(sheet.getByRole('status')).toHaveText(zh ? '已保存' : 'Saved')
	assert.ok((await read()).due_date.startsWith('0001-01-01'))
	await press(sheet.getByRole('button', { name: zh ? '完成' : 'Done', exact: true }))
	await expect(sheet).toHaveCount(0)

	await press(trigger)
	await press(setTime)
	await expect(time).toHaveValue('23:59')
	await p.keyboard.press('Escape')
	await expect(sheet).toHaveCount(0)
	await press(trigger)
	await press(tomorrowShortcut)
	await expect(sheet.getByRole('status')).toHaveText(zh ? '已保存' : 'Saved')
	assert.equal(local((await read()).due_date), tomorrow + ' 23:59:00')
	await press(sheet.getByRole('button', { name: zh ? '完成' : 'Done', exact: true }))
	await expect(sheet).toHaveCount(0)

	const preference = '09:45'
	const preferenceHint = timezone + ' · ' + (zh ? '默认时刻 ' : 'Default time ') + preference
	await saveSettings({ frontend_settings: { default_due_time: preference } })
	const user = await ctx.request.get(api + '/user', { headers })
	assert.equal(user.status(), 200)
	assert.equal((await user.json()).settings.frontend_settings.default_due_time, preference)

	// Choosing another calendar cell must retain an existing time, including seconds.
	const existing = tomorrow + 'T10:14:37.000Z'
	const nextDate = shiftDay(tomorrow, tomorrow.endsWith('-01') ? 1 : -1)
	const seeded = await ctx.request.patch(api + path, {
		headers: { ...headers, 'Content-Type': 'application/json-patch+json' },
		data: [{ op: 'replace', path: '/due_date', value: existing }],
	})
	assert.equal(seeded.status(), 200)
	assert.equal(new Date((await read()).due_date).toISOString(), existing)
	await p.reload()
	await press(trigger)
	await expect(day(tomorrow)).toHaveAttribute('aria-pressed', 'true')
	await press(day(nextDate))
	await expect(day(nextDate)).toHaveAttribute('aria-pressed', 'true')
	await expect(sheet.getByRole('status')).toHaveText(zh ? '已保存' : 'Saved')
	assert.equal(local((await read()).due_date), nextDate + local(existing).slice(10))
	await press(sheet.getByRole('button', { name: zh ? '完成' : 'Done', exact: true }))
	await expect(sheet).toHaveCount(0)

	const outcomes = {}
	for (const source of ['calendar', 'shortcut', 'confirmation']) {
		const created = await ctx.request.post(api + '/projects/' + project + '/tasks', {
			headers,
			data: { title: 'Preferred due time ' + width + ' ' + source },
		})
		assert.equal(created.status(), 201)
		const endpoint = '/tasks/' + (await created.json()).id
		const deadline = async () => {
			const read = await ctx.request.get(api + endpoint, { headers })
			assert.equal(read.status(), 200)
			return (await read.json()).due_date
		}
		const writes = []
		const countWrite = (request) => {
			if (request.method() === 'PATCH' && new URL(request.url()).pathname === '/api/v2' + endpoint)
				writes.push(request)
		}
		p.on('request', countWrite)
		await p.goto(base + endpoint)
		await press(trigger)
		await expect(sheet).toBeVisible()
		assert.match(await deadline(), /^0001-01-01/)
		if (source === 'confirmation') {
			await expect(sheet.locator('.value small')).toHaveText(preferenceHint)
			await p.screenshot({ path: folder + '/preferred-' + width + '.png' })
			await press(setTime)
			await expect(time).toBeVisible()
			outcomes.prefilled = await time.inputValue()
			await press(day(tomorrow))
			await expect(day(tomorrow)).toHaveAttribute('aria-pressed', 'true')
			outcomes.selected = await time.inputValue()
			assert.equal(writes.length, 0)
			await press(sheet.getByRole('button', { name: zh ? '确认' : 'Confirm', exact: true }))
			await expect(sheet).toHaveCount(0)
		} else {
			await press(source === 'calendar' ? day(tomorrow) : tomorrowShortcut)
			await expect(sheet.getByRole('status')).toHaveText(zh ? '已保存' : 'Saved')
			await expect(day(tomorrow)).toHaveAttribute('aria-pressed', 'true')
		}
		outcomes[source] = local(await deadline())
		assert.equal(writes.length, 1)
		p.off('request', countWrite)
	}
	const expected = tomorrow + ' ' + preference + ':00'
	console.log(engine, width, timezone, 'preferred due time', outcomes)
	assert.deepEqual(outcomes, {
		calendar: expected,
		shortcut: expected,
		prefilled: preference,
		selected: preference,
		confirmation: expected,
	})

	const peer = await account(width, 'visitor', height)
	await peer.p.goto(base + path)
	await expect(peer.p.getByText(task.title, { exact: true }).first()).toBeVisible({ timeout: 15000 })
	await expect(peer.p.getByRole('button', { name: zh ? '截止日期' : 'Due date', exact: true })).toHaveCount(0)
	console.log(
		engine,
		width,
		timezone,
		'60 paragraphs, month, focus, scroll lock, calendar noon, dismiss, reload, clear, preserve time, read-only OK',
	)
	await peer.ctx.close()
	await ctx.close()
}
try {
	await run(375, 740, 'America/New_York')
	await run(320, 640, 'Asia/Shanghai')
	await run(1366, 850, 'Europe/Berlin')
	assert.deepEqual(errors, [])
} finally {
	await browser.close()
}
