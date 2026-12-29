import assert from 'node:assert/strict'

const button = (scope, name) => scope.getByRole('button', { name, exact: true })

export async function taskReminders({ actor, project, openPage, taskPath, taskChange, legacy, version, base, expect }) {
	for (const width of [1440, 320]) {
		const owner = await actor(width, 'reader')
		const viewer = await actor(width, 'visitor')
		const { p, read, create, press, shot } = owner
		try {
			const { path } = await project(owner, 'Reminder choices from task details')
			const { username } = await viewer.read('/user')
			await create(path + '/users', { username, permission: 0 })
			const due = '2040-04-04T15:00:00Z'
			const start = '2040-04-03T08:30:00Z'
			const variants = [
				{ label: 'No schedule', kind: 'fixed', dates: {} },
				{ label: 'Due reminder', kind: 'due_date', dates: { due_date: due }, anchor: 'Due Date' },
				{ label: 'Start reminder', kind: 'start_date', dates: { start_date: start }, anchor: 'Start Date' },
				{ label: 'Custom reminder', kind: 'due_date', dates: { due_date: due }, amount: 10 },
				{ label: 'Fixed despite due date', kind: 'fixed', dates: { due_date: due }, switch: true },
			]
			const tomorrow = new Date(Date.now() + 86400_000).toISOString().slice(0, 10)
			let fixedRoute
			const methods = new Map()
			p.on('request', (request) => {
				const route = new URL(request.url()).pathname
				if (methods.has(route) && request.method() !== 'GET') methods.get(route).push(request.method())
			})
			for (const scenario of variants) {
				const task = await create(path + '/tasks', { title: scenario.label, ...scenario.dates })
				const route = taskPath(task)
				const writes = []
				methods.set('/api/v2' + route, writes)
				const entry = legacy
					? p.locator('.task-view .action-buttons .button').filter({ hasText: 'Set Reminders' })
					: button(p, 'Set reminders')
				await openPage(p, base + route, p.getByRole('heading', { name: task.title, exact: true }))
				await press(entry)
				const panel = legacy ? p.locator('.reminder-options-popup.is-open')
					: p.getByRole('dialog', { name: 'Reminders', exact: true })
				const add = legacy
					? p.locator('.task-view .columns.details .column button').filter({ hasText: 'Add a reminder' })
					: button(panel, 'Add reminder')
				if (!legacy) await expect(add).toBeFocused()
				await press(add)
				await expect(panel).toBeVisible()
				const confirm = button(panel, legacy ? 'Confirm' : 'Save')
				let receipt
				if (scenario.kind === 'fixed') {
					if (scenario.switch) {
						if (legacy) await press(button(panel, 'Date and time'))
						else await panel.getByLabel('Reminder type 1', { exact: true }).selectOption('')
					}
					await expect(confirm).toBeVisible()
					if (!scenario.switch) await expect(confirm).toBeDisabled()
					const shortcut = legacy ? panel.locator('.datepicker__quick-select-date').filter({ hasText: 'Tomorrow' })
						: button(panel, 'Tomorrow')
					if (!scenario.switch) {
						if (legacy) await press(panel.locator('.calendar-month__day:not(:disabled)').first())
						else await panel.getByLabel('Reminder time', { exact: true }).fill(tomorrow + 'T09:00')
						await expect(confirm).toBeEnabled()
						assert.deepEqual(writes, [])
					}
					await press(shortcut)
					assert.deepEqual((await read(route)).reminders ?? [], [])
					assert.deepEqual(writes, [])
					if (!scenario.switch) {
						await shot('fixed-reminder-before-save')
						if (!legacy) {
							await p.keyboard.press('Escape')
							await expect(panel.getByRole('alert')).toHaveText('Discard your edits?')
							await press(button(panel, 'Discard'))
							await expect(panel).toBeHidden()
							await expect(entry).toBeFocused()
							assert.deepEqual(writes, [])
							await press(entry)
							await press(add)
							await expect(confirm).toBeDisabled()
							await press(shortcut)
						}
					}
					receipt = taskChange(p, route)
					await press(confirm)
				} else if (scenario.amount) {
					if (legacy) await press(button(panel, 'Custom'))
					const offset = legacy ? panel.locator('.reminder-period input') : panel.getByLabel('Offset', { exact: true })
					const unit = legacy ? panel.locator('.reminder-period select').first() : panel.getByLabel('Offset unit', { exact: true })
					await offset.fill(String(scenario.amount))
					await unit.selectOption(legacy ? 'days' : '86400')
					assert.deepEqual(writes, [])
					receipt = taskChange(p, route)
					await press(confirm)
				} else {
					const preset = panel.getByRole('button', { name: new RegExp('^1 day before ' + scenario.anchor + '$', 'i') })
					await expect(preset).toBeVisible()
					if (legacy) {
						receipt = taskChange(p, route)
						await press(preset)
					} else {
						await press(preset)
						assert.deepEqual(writes, [])
						receipt = taskChange(p, route)
						await press(confirm)
					}
				}
				assert.equal((await receipt).status(), 200)
				await expect(panel).toBeHidden()
				if (!legacy) await expect(entry).toBeFocused()
				assert.deepEqual(writes, ['PATCH'])
				const persisted = await read(route)
				assert.equal(persisted.reminders.length, 1)
				const [reminder] = persisted.reminders
				if (scenario.kind === 'fixed') {
					assert.equal(reminder.relative_to, '')
					assert.equal(reminder.relative_period, 0)
					assert.equal(new Date(reminder.reminder).toISOString().slice(0, 10), tomorrow)
				} else {
					assert.equal(reminder.relative_to, scenario.kind)
					assert.equal(reminder.relative_period, -86400 * (scenario.amount || 1))
				}
				for (const [field, stamp] of Object.entries(scenario.dates))
					assert.equal(Date.parse(persisted[field]), Date.parse(stamp))
				if (scenario.kind === 'fixed' && !scenario.switch) fixedRoute = route
			}
			assert(fixedRoute)
			await viewer.send(fixedRoute)
			await viewer.send(fixedRoute, { method: 'PATCH', status: 403, data: [{ op: 'replace', path: '/reminders', value: [] }] })
			await openPage(viewer.p, base + fixedRoute, viewer.p.getByRole('heading', { name: variants[0].label, exact: true }))
			await expect(viewer.p.getByRole('heading', { name: variants[0].label, exact: true })).toBeVisible()
			if (!legacy) await expect(button(viewer.p, 'Set reminders')).toHaveCount(0)
			assert.equal((await read(fixedRoute)).reminders.length, 1)
			console.log(version, width, 'fixed picker is staged, relative presets/custom, fixed with due, five exact patches and reader rejected PASS')
		} finally {
			await Promise.all([owner.ctx.close(), viewer.ctx.close()])
		}
	}
}
