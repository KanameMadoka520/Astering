import assert from 'node:assert/strict'

const button = (parent, name) => parent.getByRole('button', { name, exact: true })

export async function taskDateExact(ctx) {
	const { actor, project, openPage, taskPath, legacy, version, base, expect } = ctx
	const owner = await actor(1440, 'reader')
	const { p, send, read, create, shot } = owner
	try {
		await send('/user/settings/general', {
			method: 'PATCH',
			patchType: 'application/merge-patch+json',
			status: [200, 204, 304],
			data: { timezone: 'UTC', language: 'en' },
		})
		const { path } = await project(owner, 'Verify each deadline control')
		const fresh = await create(path + '/tasks', { title: 'Choose first date on the calendar' })
		const existing = await create(path + '/tasks', {
			title: 'Change existing civil date and time separately',
			due_date: '2035-02-01T10:14:00Z',
		})
		const pendingDay = new Date().toISOString().slice(0, 10)
		const controls = legacy
			? p.locator('.datepicker-popup').filter({ visible: true })
			: p.getByRole('dialog', { name: 'Due date', exact: true })
		const action = button(p, legacy ? 'Set Due Date' : 'Due date')
		const original = p
			.locator('.task-view .columns.details .column')
			.filter({ hasText: 'Due Date' })
			.locator('.datepicker .show')
		const options = legacy
			? controls.locator('.datepicker__quick-select-date')
			: controls.locator('[data-quick-date]')
		const saved = new Map()
		p.on('request', (request) => {
			if (request.method() !== 'PATCH') return
			const pathname = new URL(request.url()).pathname
			if (!['/api/v2' + taskPath(fresh), '/api/v2' + taskPath(existing)].includes(pathname)) return
			const body = request.postDataJSON()
			assert(Array.isArray(body) && body.some((field) => field.op !== 'test' && field.path === '/due_date'))
			saved.set(pathname, (saved.get(pathname) ?? 0) + 1)
		})
		const writes = (task) => saved.get('/api/v2' + taskPath(task)) ?? 0
		const next = (task) =>
			p.waitForResponse(
				(response) =>
					response.request().method() === 'PATCH' &&
					new URL(response.url()).pathname === '/api/v2' + taskPath(task),
			)
		const current = (task) => read(taskPath(task)).then((record) => record.due_date)
		const close = async () => {
			await p.keyboard.press('Escape')
			await expect(controls).toBeHidden()
		}
		const date = (key) => controls.locator('[data-date="' + key + '"]')

		await openPage(p, base + taskPath(fresh), action)
		await action.click()
		await expect(controls).toBeVisible()
		if (legacy) {
			await expect(original).toBeFocused()
			await expect(options.first()).not.toBeFocused()
			await p.keyboard.press('Tab')
			await expect(options.first()).toBeFocused()
		}
		const today = legacy ? controls.locator('.calendar-month__day.is-today') : date(pendingDay)
		let receipt = next(fresh)
		await today.click()
		if (legacy) {
			assert.equal(writes(fresh), 0)
			await button(controls, 'Confirm').click()
		} else await expect(controls.getByRole('status')).toHaveText('Saved')
		assert((await receipt).ok())
		const firstDue = await current(fresh)
		assert.equal(firstDue.slice(0, 10), pendingDay)
		assert.equal(writes(fresh), 1)
		console.log(version, 'first explicit calendar date local time', firstDue.slice(11, 16))
		await shot('first-marked-calendar-day')
		if (legacy) await expect(controls).toBeHidden()
		else await button(controls, 'Done').click()

		await openPage(p, base + taskPath(existing), action)
		await action.click()
		await expect(controls).toBeVisible()
		const fifth = legacy
			? controls.getByRole('button', { name: 'February 5, 2035', exact: true })
			: date('2035-02-05')
		receipt = next(existing)
		await fifth.click()
		if (legacy) {
			assert.equal(writes(existing), 0)
			await button(controls, 'Confirm').click()
		} else await expect(controls.getByRole('status')).toHaveText('Saved')
		assert((await receipt).ok())
		assert.equal((await current(existing)).slice(0, 16), '2035-02-05T10:14')
		assert.equal(writes(existing), 1)
		if (!legacy) await button(controls, 'Done').click()

		const keyboardTrigger = legacy ? action : button(p, 'Task shortcuts')
		if (!legacy) {
			await keyboardTrigger.click()
			const dialog = p.getByRole('dialog', { name: 'Task shortcuts', exact: true })
			await dialog.getByRole('checkbox', { name: 'Enable single-key actions on this board' }).check()
			await button(dialog, 'Back to task').click()
		}
		const openKeyboard = async () => {
			await keyboardTrigger.press('d')
			await expect(controls).toBeVisible()
			await expect(options.first()).not.toBeFocused()
			await p.keyboard.press('Tab')
			await expect(options.first()).toBeFocused()
		}
		await openKeyboard()
		const count = await options.count()
		assert(count > 3)
		for (let index = 1; index < count; index++) {
			await p.keyboard.press('ArrowDown')
			await expect(options.nth(index)).toBeFocused()
		}
		await p.keyboard.press('ArrowDown')
		await expect(options.last()).toBeFocused()
		for (let index = count - 2; index >= 0; index--) {
			await p.keyboard.press('ArrowUp')
			await expect(options.nth(index)).toBeFocused()
		}
		await p.keyboard.press('ArrowUp')
		await expect(options.first()).toBeFocused()
		assert.equal(writes(existing), 1)
		await close()
		if (!legacy) await expect(action).toBeFocused()

		const input = (field) =>
			legacy
				? controls.getByRole('textbox', { name: field, exact: true })
				: controls.locator('input[type="time"]')
		for (const [field, value, time, count] of [
			['Hours', '09', '09:14', 2],
			['Minutes', '37', '09:37', 3],
		]) {
			await openKeyboard()
			const part = input(field)
			await part.fill(legacy ? value : time)
			assert.equal(writes(existing), count - 1)
			receipt = next(existing)
			await part.press('Enter')
			assert((await receipt).ok())
			await expect(controls).toBeHidden()
			assert.equal((await current(existing)).slice(0, 16), '2035-02-05T' + time)
			assert.equal(writes(existing), count)
			await p.reload()
			await openKeyboard()
			await expect(part).toHaveValue(legacy ? value : time)
			await shot(field.toLowerCase() + '-deadline-value-reloads')
			await close()
		}
		console.log(
			version,
			'1440 pick first and existing dates, bound all shortcut stops, save hours and minutes separately, and cold readback PASS',
		)
	} finally {
		await owner.ctx.close()
	}
}

export async function taskDateNoon(ctx) {
	const { actor, project, openPage, taskPath, legacy, version, base, expect } = ctx
	assert(!legacy)
	const cases = [
		{
			width: 390,
			language: 'en',
			due: 'Due date',
			set: 'Set time',
			today: 'Today',
			done: 'Done',
			confirm: 'Confirm',
			hint: 'Calendar day 12:00, quick date 23:59',
		},
		{
			width: 320,
			language: 'zh-CN',
			due: '截止日期',
			set: '设置时刻',
			today: '今天',
			done: '完成',
			confirm: '确认',
			hint: '日历日期 12:00，快捷日期 23:59',
		},
	]
	for (const { width, language, due, set, today, done, confirm, hint } of cases) {
		const owner = await actor(width, 'reader', 'America/New_York', undefined, language)
		const { p, send, read, create, press, shot } = owner
		try {
			await send('/user/settings/general', {
				method: 'PATCH',
				patchType: 'application/merge-patch+json',
				status: [200, 204, 304],
				data: { timezone: 'Asia/Shanghai', language },
			})
			const { path } = await project(owner, 'Verify calendar default time ' + width)
			const zone = 'Asia/Shanghai'
			const day = new Intl.DateTimeFormat('en-CA', {
				timeZone: zone,
				year: 'numeric',
				month: '2-digit',
				day: '2-digit',
			}).format(new Date())
			const tomorrow = new Date(Date.parse(day + 'T00:00:00Z') + 86400000).toISOString().slice(0, 10)
			const picker = p.getByRole('dialog', { name: due, exact: true })
			const trigger = button(p, due)
			const square = picker.locator('[data-date="' + day + '"]')
			const time = picker.locator('input[type="time"]')
			const writes = new Map()
			p.on('request', (request) => {
				if (request.method() !== 'PATCH') return
				const pathname = new URL(request.url()).pathname
				writes.set(pathname, (writes.get(pathname) ?? 0) + 1)
			})
			for (const [source, clock] of [
				['calendar', '12:00'],
				['quick', '23:59'],
				['manual', '08:42'],
			]) {
				const expectedDay = source === 'manual' ? tomorrow : day
				const item = await create(path + '/tasks', { title: 'Choose time with ' + source })
				const endpoint = taskPath(item)
				const route = '/api/v2' + endpoint
				await openPage(p, base + endpoint, trigger)
				await press(trigger)
				await expect(picker.getByText(hint, { exact: false })).toBeVisible()
				if (source === 'manual') {
					await press(button(picker, set))
					await press(square)
					await expect(time).toHaveValue('12:00')
					// The staged picker intentionally omits Today after 21:00 local time.
					await press(button(picker, language === 'zh-CN' ? '明天' : 'Tomorrow'))
					await expect(time).toHaveValue('23:59')
					await time.fill(clock)
					await press(picker.locator('[data-date="' + tomorrow + '"]'))
					await expect(time).toHaveValue(clock)
				}
				assert.equal(writes.get(route) ?? 0, 0)
				const response = p.waitForResponse(
					(response) => response.request().method() === 'PATCH' && new URL(response.url()).pathname === route,
				)
				if (source === 'calendar') await press(square)
				else await press(button(picker, source === 'manual' ? confirm : today))
				assert((await response).ok())
				assert.equal(
					Date.parse((await read(endpoint)).due_date),
					Date.parse(expectedDay + 'T' + clock + ':00+08:00'),
				)
				assert.equal(writes.get(route), 1)
				if (source === 'manual') {
					await expect(picker).toBeHidden()
					await expect(trigger).toBeFocused()
					await press(trigger)
				}
				await expect(picker.getByText(expectedDay + ' ' + clock, { exact: true })).toBeVisible()
				assert.equal(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), true)
				await shot(source + '-actual-local-deadline')
				await press(button(picker, done))
				assert.equal(writes.get(route), 1)
			}
			console.log(
				version,
				width,
				language,
				'shows correct local time before and after direct calendar or preset, retains explicit time, one write each PASS',
			)
		} finally {
			await owner.ctx.close()
		}
	}
}
