import assert from 'node:assert/strict'
import { expect as baseExpect } from '@playwright/test'

const expect = baseExpect.configure({ timeout: 8500 })
const date = '2026-11-08'
const nextDate = '2026-11-09'
const title = 'Shared Sunday appointment'
const button = (root, name) => root.getByRole('button', { name, exact: true })
const drawer = (page) => page.locator('dialog[open]').filter({ has: page.locator('[data-detail-close]') })
const historyLength = (page) => page.evaluate(() => history.length)

function calendarPosition(page, date, view) {
	const selected =
		view === 'week' ? `.chosen[data-timeline-date="${date}"]` : `[data-day="${date}"][aria-pressed=true]`
	return page.locator(`.calendar-content.${view === 'week' ? 'timed' : 'agenda'} ${selected}`)
}

// Cover the brief inert interval that WebKit can leave after a native modal.
// Exercise these cases after the ordinary close, Back and Forward checks.
async function delayedFocus(page, event, root, move) {
	await event.focus()
	await event.press('Enter')
	await expect(drawer(page).getByRole('heading', { name: title, exact: true })).toBeVisible()
	const probe = await event.evaluateHandle((target, move) => {
		const other = document.querySelector('.calendar-content [data-day][aria-pressed=true]')
		if (!(other instanceof HTMLButtonElement)) throw new Error('No selected day')
		const originalFocus = target.focus.bind(target)
		const state = { attempts: 0 }
		target.focus = (options) => {
			if (++state.attempts > 1) return originalFocus(options)
			target.blur()
			if (move) requestAnimationFrame(() => other.focus({ preventScroll: true }))
		}
		return {
			attempts: () => state.attempts,
			remove() {
				delete target.focus
			},
		}
	}, move)
	try {
		await button(drawer(page), 'Close').click()
		await expect(page).toHaveURL(root)
		await expect(drawer(page)).toHaveCount(0)
		await expect(move ? calendarPosition(page, date, 'agenda') : event).toBeFocused()
		await page.evaluate(
			() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
		)
		await expect(move ? calendarPosition(page, date, 'agenda') : event).toBeFocused()
		assert.equal(await probe.evaluate((p) => p.attempts()), move ? 1 : 2)
	} finally {
		await probe.evaluate((p) => p.remove())
		await probe.dispose()
	}
}

export async function calendarTaskShare({ browser, engine, login, origin, screenshot, watch }) {
	const root = origin + '/calendar'
	async function device(width, day) {
		const context = await browser.newContext({
			viewport: { width, height: 844 },
			locale: 'en-US',
			timezoneId: 'UTC',
			hasTouch: width < 768,
			isMobile: width < 768 && engine !== 'firefox',
			serviceWorkers: 'block',
			reducedMotion: 'reduce',
		})
		await login(context, 'en')
		const page = await context.newPage()
		await page.clock.setFixedTime(new Date(day + 'T12:00:00Z'))
		return { context, page, calls: watch(page) }
	}
	const setup = await browser.newContext()
	let project, task
	try {
		const api = await login(setup, 'en')
		project = await api('/projects', { title: 'Calendar link sharing' })
		task = await api(`/projects/${project.id}/tasks`, {
			title,
			start_date: date + 'T12:15:00Z',
			end_date: date + 'T12:45:00Z',
		})
	} finally {
		await setup.close()
	}

	const reports = []
	for (const [width, otherWidth, view, otherView] of [
		[1440, 390, 'week', 'agenda'],
		[390, 1440, 'agenda', 'week'],
	]) {
		const source = await device(width, date)
		const receiver = await device(otherWidth, nextDate)
		try {
			const { page } = source
			await page.goto(root)
			const event = page.locator('.calendar-content').getByRole('button', { name: new RegExp(title) })
			await expect(calendarPosition(page, date, view)).toHaveCount(1)
			const before = await historyLength(page)
			await event.focus()
			await expect(event).toBeFocused()
			await event.press('Enter')
			await expect(drawer(page).getByRole('heading', { name: title, exact: true })).toBeVisible()
			const opened = page.url()
			const copied = new URL(opened)
			assert.equal(copied.searchParams.get('task'), String(task.id))
			assert.equal(await historyLength(page), before + 1)
			await button(drawer(page), 'Close').click()
			await expect(page).toHaveURL(root)
			await expect(drawer(page)).toHaveCount(0)
			await expect(event).toBeFocused()
			assert.equal(copied.searchParams.get('date'), date)
			assert.equal(copied.searchParams.get('view'), view)
			await screenshot(page, width + '-share-focus')
			await page.goForward()
			await expect(page).toHaveURL(opened)
			await expect(drawer(page).getByRole('heading', { name: title, exact: true })).toBeVisible()
			await page.goBack()
			await expect(page).toHaveURL(root)
			await expect(drawer(page)).toHaveCount(0)
			assert.equal(await historyLength(page), before + 1)
			if (width === 1440) {
				await page.goForward()
				const description = drawer(page).getByRole('region', { name: 'Description', exact: true })
				await button(description, 'Edit description').click()
				const draft = description.getByRole('textbox', { name: 'Task description', exact: true })
				await draft.fill('Keep the unsent draft when canceling Back.')
				await button(description, 'Discard').click()
				const confirmation = page.waitForEvent('dialog')
				await page.evaluate(() => history.back())
				const choice = await confirmation
				assert.equal(choice.type(), 'confirm')
				await choice.dismiss()
				await expect(page).toHaveURL(opened)
				await expect(draft).toContainText('Keep the unsent draft when canceling Back.')
				assert.equal(await historyLength(page), before + 1)
				await button(description, 'Discard draft').click()
				await button(drawer(page), 'Close').click()
				await expect(page).toHaveURL(root)
			}

			const target = receiver.page
			await target.goto(root)
			await expect(calendarPosition(target, nextDate, otherView)).toHaveCount(1)
			await target.goto(opened)
			await expect(drawer(target).getByRole('heading', { name: title, exact: true })).toBeVisible()
			const received = await historyLength(target)
			await screenshot(target, otherWidth + '-share-received')
			await button(drawer(target), 'Close').click()
			copied.searchParams.delete('task')
			await expect(target).toHaveURL(copied.href)
			await expect(calendarPosition(target, date, view)).toHaveCount(1)
			assert.equal(await historyLength(target), received)
			await target.goto(`${root}?task=${task.id}`)
			await expect(drawer(target).getByRole('heading', { name: title, exact: true })).toBeVisible()
			await button(drawer(target), 'Close').click()
			await expect(target).toHaveURL(root)
			await expect(calendarPosition(target, nextDate, otherView)).toHaveCount(1)
			assert.deepEqual(source.calls.writes, [])
			assert.deepEqual(receiver.calls.writes, [])
			if (width === 1440) {
				await button(page.locator('.cal-controls'), 'Schedule').click()
				const form = page.getByRole('dialog', { name: 'Schedule an event' })
				const createdTitle = 'New shareable calendar event'
				await form.getByRole('textbox', { name: 'Title' }).fill(createdTitle)
				await form.getByRole('combobox', { name: 'Project', exact: true }).selectOption(String(project.id))
				await button(form, 'Save event').click()
				await expect(drawer(page).getByRole('heading', { name: createdTitle })).toBeVisible()
				const created = new URL(page.url())
				assert.equal(created.searchParams.get('date'), date)
				assert.equal(created.searchParams.get('view'), view)
				assert.match(created.searchParams.get('task') ?? '', /^[1-9]\d*$/)
				assert.notEqual(created.searchParams.get('task'), String(task.id))
				assert.equal(await historyLength(page), before + 1)
				await button(drawer(page), 'Close').click()
				await expect(page).toHaveURL(root)
				assert.deepEqual(source.calls.writes, ['POST'])
			}
			if (width === 390) {
				await delayedFocus(page, event, root, false)
				await delayedFocus(page, event, root, true)
				assert.deepEqual(source.calls.writes, [])
			}
			reports.push({ width, otherWidth, date, nextDate, view })
		} catch (error) {
			await screenshot(source.page, `${width}-share-source-failure`).catch(() => {})
			await screenshot(receiver.page, `${otherWidth}-share-receiver-failure`).catch(() => {})
			throw error
		} finally {
			await source.context.close()
			await receiver.context.close()
		}
	}
	return reports
}
