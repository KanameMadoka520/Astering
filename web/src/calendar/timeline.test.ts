import { describe, expect, it } from 'vitest'
import { TimelinePositions, dayMinutes, focusMinute, hourTicks } from './timeline'

const zone = 'America/New_York'
const spring = { date: '2031-03-09', start_at: '2031-03-09T05:00:00Z', end_at: '2031-03-10T04:00:00Z' }
const autumn = { date: '2031-11-02', start_at: '2031-11-02T04:00:00Z', end_at: '2031-11-03T05:00:00Z' }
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
