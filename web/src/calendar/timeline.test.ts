import { describe, expect, it } from 'vitest'
import {
	TimelinePositions,
	dayMinutes,
	focusMinute,
	hourTicks,
	initialTimelineScroll,
	timelineColumnOffset,
	timelineInlineOffset,
} from './timeline'

const zone = 'America/New_York'
const spring = { date: '2031-03-09', start_at: '2031-03-09T05:00:00Z', end_at: '2031-03-10T04:00:00Z' }
const autumn = { date: '2031-11-02', start_at: '2031-11-02T04:00:00Z', end_at: '2031-11-03T05:00:00Z' }
describe('Timeline horizontal position', () => {
	it('centres the requested date in the usable area after the time ruler', () => {
		expect(timelineColumnOffset(0, 164, 378, 50)).toBe(0)
		expect(timelineColumnOffset(4, 164, 378, 50)).toBe(574)
		expect(timelineColumnOffset(4, 400, 378, 50)).toBe(1600)
	})
	it.each([
		{ rtl: false, scrollLeft: 574, overscrollStart: -12, overscrollEnd: 840 },
		{ rtl: true, scrollLeft: -574, overscrollStart: 12, overscrollEnd: -840 },
	])(
		'saves the same logical offset in both directions (RTL $rtl)',
		({ rtl, scrollLeft, overscrollStart, overscrollEnd }) => {
			expect(timelineInlineOffset(scrollLeft, 820, rtl)).toBe(574)
			expect(timelineInlineOffset(overscrollStart, 820, rtl)).toBe(0)
			expect(timelineInlineOffset(overscrollEnd, 820, rtl)).toBe(820)
			expect(timelineInlineOffset(scrollLeft, 0, rtl)).toBe(0)
		},
	)
})
describe('First visit to an unpositioned time grid', () => {
	const at = (visualTopMinutes: number, visualDurationMinutes = 60) => ({
		visualTopMinutes,
		visualDurationMinutes,
	})
	const column = (events: ReturnType<typeof at>[], overflow: ReturnType<typeof at>[] = []) => ({
		layout: { events, overflow },
		budget: { min: 50 },
	})
	it('shows a morning group when the default would be after the occupied interval', () => {
		const group = column([], [at(360, 120)])
		expect(initialTimelineScroll([group], 780, 1, 540, 1440)).toBe(300)
		expect(initialTimelineScroll([group], 780, 2, 510, 1440)).toBe(600)
	})

	it('keeps the initial position inside a long group when its start is above the viewport', () => {
		const group = column([], [at(360, 960)])
		expect(initialTimelineScroll([group], 780, 1, 540, 1440)).toBe(780)
		expect(initialTimelineScroll([group], 780, 2, 510, 1440)).toBe(1560)
	})
	it('preserves useful visible content in a neighbouring column, including ongoing events', () => {
		const early = column([at(60)])
		expect(initialTimelineScroll([early, column([at(500)])], 480, 1, 360, 1440)).toBe(480)
		expect(initialTimelineScroll([column([at(30, 600)])], 480, 1, 360, 1440)).toBe(480)
		expect(initialTimelineScroll([column([])], 480, 1, 360, 1440)).toBe(480)
	})
	it('chooses the nearest offscreen card and clamps on short, repeated and fully visible days', () => {
		const sparse = column([at(0), at(930)])
		expect(initialTimelineScroll([sparse], 480, 1, 360, 1440)).toBe(900)
		expect(initialTimelineScroll([column([at(1440)])], 480, 1, 360, 1500)).toBe(1140)
		expect(initialTimelineScroll([column([at(1320)])], 480, 1, 360, 1380)).toBe(1020)
		expect(initialTimelineScroll([sparse], 480, 0.25, 480, 1440)).toBe(0)
	})
	it('keeps the card on screen when a zoomed hour is taller than the viewport', () => {
		const top = initialTimelineScroll([column([at(90)])], 500, 4, 90, 1440)
		expect(top).toBeLessThanOrEqual(360)
		expect(top + 90).toBeGreaterThanOrEqual(360 + 76)
	})
})
describe('Timeline wall clocks and navigation', () => {
	it.each(['zh-CN', 'en'] as const)(
		'uses the account clock in %s, skipping a missing hour and distinguishing repeated labels',
		(lang) => {
			const gap = hourTicks(spring, zone, lang),
				repeat = hourTicks(autumn, zone, lang)
			expect(gap).toHaveLength(23)
			expect(gap[2].time).toBe('03:00')
			expect(gap[22].time).toBe('23:00')
			expect(repeat).toHaveLength(25)
			expect(repeat[1].time).toBe('01:00')
			expect(repeat[2].time).toBe('01:00')
			expect(repeat[1].offset).not.toEqual(repeat[2].offset)
			expect(repeat[24].time).toBe('23:00')
		},
	)
	it('anchors voice links on the first repeated time and rejects missing or out-of-window targets', () => {
		expect(focusMinute(autumn, '2031-11-02T01:30', zone)).toBe(90)
		expect(focusMinute(autumn, '2031-11-02T23:59', zone)).toBe(1499)
		expect(focusMinute(autumn, '2031-11-03T00:00', zone)).toBeUndefined()
		expect(focusMinute(spring, '2031-03-09T02:30', zone)).toBeUndefined()
		expect(focusMinute(spring, '2031-03-09T03:30', zone)).toBe(150)
	})
	it('preserves fractional-hour transitions', () => {
		const day = { date: '2026-10-04', start_at: '2026-10-03T13:30:00Z', end_at: '2026-10-04T13:00:00Z' }
		expect(dayMinutes(day)).toBe(1410)
		expect(hourTicks(day, 'Australia/Lord_Howe', 'en')[2].time).toBe('02:30')
	})
	it('bounds per-calendar positions and preserves a deliberate return to midnight', () => {
		const cache = new TimelinePositions()
		for (let i = 0; i < 16; i++) cache.save('day' + i, 120, 0)
		cache.save('day0', 0, 1.4)
		cache.save('day16', 230, 0)
		expect(cache.get('day1')).toBeUndefined()
		expect(cache.get('day0')).toEqual({ minutes: 0, columns: 1.4 })
		expect(new TimelinePositions().get('day0')).toBeUndefined()
	})
})
