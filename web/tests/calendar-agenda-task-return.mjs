import assert from 'node:assert/strict'
import { expect as baseExpect } from '@playwright/test'

const expect = baseExpect.configure({ timeout: 8500 })
const date = '2026-11-03'
const midnight = Date.parse(date + 'T00:00:00+08:00')
const time = (minute) => new Date(midnight + minute * 60_000).toISOString()
const description = 'Synthetic calendar appointment details.'
const fixture = (title, first, last, extra = {}) => ({
	title,
	description: `<p>${description}</p>`,
	priority: 3,
	start_date: time(first),
	end_date: time(last),
	...extra,
})
const button = (root, name) => root.getByRole('button', { name, exact: true })

export async function calendarTaskReturn({ browser, engine, login, origin, screenshot, watch }) {
	const width = engine === 'webkit' ? 320 : 390
	const zh = engine === 'chromium'
	const tr = (en, cn) => (zh ? cn : en)
	const context = await browser.newContext({
		viewport: { width, height: 790 },
		locale: tr('en-US', 'zh-CN'),
		timezoneId: 'Europe/Paris',
		hasTouch: true,
		isMobile: engine !== 'firefox',
		serviceWorkers: 'block',
		reducedMotion: 'reduce',
	})
	const page = await context.newPage()
	const calls = watch(page)
	const timeline = page.locator('[data-voice-scroll="timeline"]')
	const day = timeline.locator(`[data-timeline-date="${date}"]`)
	const scroll = () => timeline.evaluate(({ scrollTop, scrollLeft }) => [scrollTop, scrollLeft])
	const dialogs = page.locator('dialog[open]')
	const details = dialogs.filter({ has: page.locator('[data-detail-close]') })
	const agenda = dialogs.filter({ has: page.locator(`[data-agenda-date="${date}"]`) })
	async function inspect(event, title, keyboard = false) {
		await event.scrollIntoViewIfNeeded()
		await (keyboard ? event.press('Enter') : event.tap())
		await expect(details.getByText(description, { exact: true })).toBeVisible()
		await expect(details.getByText(title, { exact: true }).first()).toBeVisible()
		await expect(dialogs).toHaveCount(1)
		await expect.poll(() => details.evaluate((el) => el.contains(document.activeElement))).toBe(true)
		if (keyboard) await page.keyboard.press('Escape')
		else await button(details, tr('Close', '关闭')).tap()
		await expect(details).toHaveCount(0)
		await expect(event, `Return focus to ${title} after closing details`).toBeFocused()
	}
	try {
		const api = await login(context, tr('en', 'zh-CN'), 'Asia/Shanghai')
		await api('/user/settings/general', { frontend_settings: { time_format: '24h' } }, 'PATCH', [200, 304])
		const project = await api('/projects', { title: 'Calendar task return' })
		const tasks = [
			fixture('Crossing midnight', -20, 35),
			fixture('Midnight minute', 3, 4),
			...Array.from({ length: 7 }, (_, index) =>
				fixture(`Overlapping booking ${index + 1}`, -17 + index, 16 + index),
			),
			fixture('Morning minute', 394, 395),
			...Array.from({ length: 30 }, (_, index) =>
				fixture(`Afternoon booking ${index + 1}`, 580 + index * 18, 587 + index * 18),
			),
			fixture('Late minute', 1114, 1115),
			fixture('Lower priority booking', 3, 8, { priority: 1 }),
			fixture('Completed booking', 3, 8, { done: true }),
		]
		await api(`/projects/${project.id}/tasks/bulk`, { tasks })
		const params = new URLSearchParams({ view: 'week', date, at: '00:05', zoom: '100', lunar: '0' })
		await page.goto(`${origin}/calendar?${params}`)
		const filters = button(page, tr('Filters', '筛选'))
		await filters.tap()
		await page
			.getByRole('combobox', { name: tr('Filter project', '按项目筛选'), exact: true })
			.selectOption(String(project.id))
		await page.getByLabel(tr('High priority', '高优先级'), { exact: true }).check()
		await expect(page).toHaveURL(
			(url) =>
				url.searchParams.get('project') === String(project.id) && url.searchParams.get('important') === '1',
		)
		await filters.tap()
		const direct = day.getByRole('button', { name: /06:34–06:35.*Morning minute/ })
		await direct.scrollIntoViewIfNeeded()
		const before = await scroll()
		const url = page.url()
		const reads = calls.ranges
		await inspect(direct, 'Morning minute')
		await expect.poll(scroll).toEqual(before)
		await expect(page).toHaveURL(url)

		const group = button(day, tr('View overlapping events · 9', '展开同时段安排 · 9'))
		await group.scrollIntoViewIfNeeded()
		const groupedPosition = await scroll()
		await group.tap()
		await expect(agenda.getByRole('button', { name: /Crossing midnight/ })).toContainText('00:00–00:35')
		for (const title of ['Lower priority booking', 'Completed booking'])
			await expect(agenda.getByText(title, { exact: true })).toHaveCount(0)
		await inspect(
			agenda.getByRole('button', { name: /00:03–00:04.*Midnight minute/ }),
			'Midnight minute',
			true,
		)
		await expect.poll(scroll).toEqual(groupedPosition)
		await expect(page).toHaveURL(url)

		await button(agenda, tr('Show full day', '查看当天全部安排')).tap()
		await button(agenda, tr('Show more', '加载更多') + ' · 1').tap()
		const late = agenda.getByRole('button', { name: /18:34–18:35.*Late minute/ })
		await late.scrollIntoViewIfNeeded()
		const agendaPosition = () => agenda.locator('.inner').evaluate((viewport) => viewport.scrollTop)
		const top = await agendaPosition()
		assert.ok(top > 500, 'The late event must require scrolling the date agenda')
		await inspect(late, 'Late minute')
		await expect.poll(agendaPosition).toBe(top)
		await screenshot(page, `${width}-restored-date-agenda`)
		await page.keyboard.press('Escape')
		await expect(dialogs).toHaveCount(0)
		await expect(group).toBeFocused()
		await expect.poll(scroll).toEqual(groupedPosition)
		await expect(page).toHaveURL(url)
		assert.deepEqual(calls, { ranges: reads, writes: [], outside: [], errors: [] })
		return { width, timeline: groupedPosition, agendaScroll: top, calendarReads: reads }
	} catch (error) {
		await screenshot(page, `${width}-task-return-failure`).catch(() => {})
		throw error
	} finally {
		await context.close()
	}
}
