import { describe, expect, it } from 'vitest'
import { elapsedText, periodLabel } from './model'
import { trackWidths, labelBudget, selectionRange, zoomScroll } from './timeline'
import { calendarHourHeight, calendarSegments, layoutCalendarTimeline } from './calendar'

describe('Calendar navigation and card sizing', () => {
	it.each([306, 346, 376, 416, 604, 1256])('fits three days in a %ipx viewport', (width) => {
		const { col, gutter } = trackWidths(width, 3, false, 16)
		expect(col).toBeGreaterThanOrEqual(80)
		expect(gutter + 3 * col).toBeLessThanOrEqual(width)
		expect(gutter + 3 * col).toBeGreaterThanOrEqual(width - 2)
	})
	it('keeps at least five em per date column as the user increases text size', () => {
		const { col, gutter, columns } = trackWidths(306, 3, false, 32)
		expect(col).toBeGreaterThanOrEqual(160)
		expect(columns).toBe(1)
		expect(gutter + col).toBeLessThanOrEqual(306)
		expect(gutter + 3 * col).toBeGreaterThan(306)
	})
	it('distinguishes shifted point labels and shifted ranges at the narrowest size', () => {
		const point = labelBudget(85, 16, true, false, false)
		const range = labelBudget(85, 16, true, false, true)
		expect(point.clockLines).toBe(2)
		expect(point.min).toBeLessThanOrEqual(calendarHourHeight(100))
		expect(range.clockLines).toBe(4)
		expect(range.min).toBeGreaterThanOrEqual(16 * 5)
		expect(labelBudget(240, 16, false, true, true).row).toBe(true)
		expect(labelBudget(240, 16, true, true, true).row).toBe(false)
	})
	it('keeps two minutes at 08:00 and a 23:59 deadline legible and on the correct day at every zoom', () => {
		const day = { date: '2031-06-16', start_at: '2031-06-16T00:00:00Z', end_at: '2031-06-17T00:00:00Z' }
		const slots = calendarSegments(
			[
				{ id: 1, start_date: '2031-06-16T08:00:00Z', end_date: '2031-06-16T08:02:00Z' },
				{ id: 2, due_date: '2031-06-16T23:59:00Z' },
			],
			[day],
		).get(day.date)!
		for (let zoom = 25; zoom <= 250; zoom++) {
			for (const rem of [16, 20, 24, 32]) {
				const px = calendarHourHeight(zoom) / 60
				const { min, clockLines } = labelBudget(5 * rem, rem, false, false, true)
				const { events } = layoutCalendarTimeline(slots, min / px, 1)
				const [short, due] = events
				expect(short.visualTopMinutes).toBe(480)
				expect(short.durationMinutes).toBe(2)
				expect(due.topMinutes).toBe(1439)
				expect(due.durationMinutes).toBe(0)
				expect(due.visualTopMinutes + due.visualDurationMinutes).toBeCloseTo(1440)
				for (const event of events)
					expect(event.visualDurationMinutes * px - 2).toBeGreaterThan(1.125 * rem + clockLines * rem + 6)
			}
		}
	})
	it('keeps the targeted minute and prefers a full first hour near the heading', () => {
		expect(zoomScroll(540, 160 / 60, 283, 32)).toBeCloseTo(1280)
		expect(zoomScroll(0, 160 / 60, 283, 32)).toBe(0)
		for (let zoom = 25; zoom <= 250; zoom++) {
			const scale = calendarHourHeight(zoom) / 60
			for (const height of [127, 197, 283, 351, 555, 654]) {
				const top = zoomScroll(540, scale, height, 16)
				const actual = 540 * scale - top
				expect(actual).toBeGreaterThanOrEqual(0)
				expect(actual).toBeLessThanOrEqual(height)
				if (top > 0) expect(Math.abs(actual - height / 2)).toBeLessThanOrEqual(16.01)
			}
		}
	})
	it('matches the drag preview to the submitted slot in either direction and at local midnight', () => {
		expect(selectionRange(555, 615, 1440)).toEqual({ from: 555, to: 630 })
		expect(selectionRange(615, 555, 1440)).toEqual({ from: 555, to: 630 })
		expect(selectionRange(555, 555, 1440)).toEqual({ from: 555, to: 585 })
		for (const duration of [1380, 1410, 1440, 1470, 1500]) {
			expect(selectionRange(duration - 15, duration - 15, duration)).toEqual({
				from: duration - 15,
				to: duration,
			})
		}
	})
})

describe('Calendar summaries', () => {
	it('keeps the civil year across month and year boundaries', () => {
		expect(periodLabel('2031-06-16', '2031-06-22', 'zh-CN')).toBe('2031年6月16–22日')
		expect(periodLabel('2031-06-16', '2031-06-22', 'en')).toBe('Jun 16–22, 2031')
		expect(periodLabel('2031-06-30', '2031-07-06', 'zh-CN')).toBe('2031年6月30日–7月6日')
		expect(periodLabel('2031-12-29', '2032-01-04', 'en')).toBe('Dec 29, 2031 – Jan 4, 2032')
		expect(periodLabel('2031-12-29', '2031-12-29', 'en')).toBe('Dec 29, 2031')
	})
	it('shows occupied minutes without rounding a two-minute task to zero hours', () => {
		expect(elapsedText(2, 'zh-CN')).toBe('2 分钟')
		expect(elapsedText(0.5, 'en')).toBe('< 1 min')
		expect(elapsedText(172, 'en')).toBe('2 h 52 min')
		expect(elapsedText(60, 'zh-CN')).toBe('1 小时')
	})
})
