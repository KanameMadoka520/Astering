import assert from 'node:assert/strict'

export async function quarterHour({
	actor,
	go,
	shot,
	newProject,
	cell,
	assertTimes,
	create,
	expect,
	legacy,
	step,
}) {
	const date = '2026-11-03'
	const checks = []
	for (const [user, width, language] of [
		['mapper', 1440, 'en'],
		['editor', 390, 'zh-CN'],
		['reader', 320, 'en'],
	]) {
		step(`${width} ${language} actual quarter-hour task creation and cold reload`)
		const person = await actor(user, width, language)
		const { page } = person
		const mobile = width < 600
		await page.setViewportSize({ width, height: 900 })
		const project = await newProject(person, 'Quarter-hour field survey')
		const route = '/calendar?' + new URLSearchParams({ view: 'day', date, project: project.id, zoom: '100' })
		const slot = cell(page, date, 10)
		await go(person, route, () => expect(slot).toBeVisible())
		await slot.scrollIntoViewIfNeeded()
		const bounds = await slot.boundingBox()
		assert.ok(bounds)
		const position = { x: bounds.width / 2, y: bounds.height / 4 + 0.5 }
		await page.evaluate(() => {
			window.calendarActivation = []
			for (const type of ['pointerup', 'touchend', 'click']) {
				document.addEventListener(
					type,
					(event) => {
						const target = event.target
						if (target instanceof HTMLElement)
							window.calendarActivation.push([type, target.localName, target.dataset.cell !== undefined])
					},
					{ once: true, capture: true },
				)
			}
		})
		await (mobile ? slot.tap({ position }) : slot.click({ position }))
		const dialog = await assertTimes(person, date + 'T10:15', date + 'T10:45')
		const measureContrast = () =>
			dialog
				.locator('label')
				.first()
				.evaluate((label) => {
					const color = (css) => {
						const canvas = document.createElement('canvas')
						canvas.width = canvas.height = 1
						const context = canvas.getContext('2d')
						context.fillStyle = css
						context.fillRect(0, 0, 1, 1)
						return [...context.getImageData(0, 0, 1, 1).data]
					}
					const luminosity = (rgba) => {
						const [r, g, b] = rgba.slice(0, 3).map((value) => {
							const channel = value / 255
							return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4
						})
						return 0.2126 * r + 0.7152 * g + 0.0722 * b
					}
					let background
					let opaque = true
					for (let element = label; element; element = element.parentElement) {
						const css = getComputedStyle(element)
						if (css.opacity !== '1') opaque = false
						const painted = color(css.backgroundColor)
						if (!background && painted[3] === 255) background = painted
						if (!background && painted[3] > 0) opaque = false
						if (element.matches('dialog, [role=dialog]')) break
					}
					const foreground = color(getComputedStyle(label).color)
					if (!opaque || !background || foreground[3] !== 255) return 0
					const values = [luminosity(background), luminosity(foreground)].sort((a, b) => a - b)
					return (values[1] + 0.05) / (values[0] + 0.05)
				})
		await expect
			.poll(measureContrast, { message: 'the schedule form has opaque text and a readable surface' })
			.toBeGreaterThanOrEqual(4.5)
		const contrast = await measureContrast()
		assert.equal(person.writes.length, 0)
		await shot(page, width + '-quarter-hour-new-form')
		const activation = await page.evaluate(() => window.calendarActivation)
		console.log(width, language, 'timetable activation', activation)
		await expect(dialog.getByPlaceholder(person.words.title, { exact: true })).toBeFocused()
		const title = 'Created from a blank quarter hour'
		const saved = await create(
			person,
			person,
			project.id,
			title,
			'2026-11-03T02:15:00Z',
			'2026-11-03T02:45:00Z',
			mobile,
		)
		const detail = legacy
			? page.locator('.task-view')
			: page.getByRole('dialog', { name: language === 'zh-CN' ? '任务详情' : 'Task details', exact: true })
		await expect(detail).toBeVisible()
		await page.keyboard.press('Escape')
		await expect(detail).toHaveCount(0)
		await page.reload()
		const event = page
			.locator(legacy ? '.calendar-time-body .calendar-event' : '.viewport [data-timeline-date] button')
			.filter({ hasText: title })
		await expect(event).toHaveCount(1)
		await event.scrollIntoViewIfNeeded()
		await expect(event).toBeVisible()
		assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
		assert.equal(person.writes.length, 1)
		assert.deepEqual(person.errors, [])
		await shot(page, width + '-quarter-hour-after-cold-reload')
		checks.push({ width, language, contrast, task: saved.id, browserWrites: person.writes.length })
		await person.context.close()
	}
	return checks
}
