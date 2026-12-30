import { describe, expect, it, vi } from 'vitest'
import { duration, elapsed, initialTimes, sleepLabel, sleepTrend, sleepIssue } from './sleep'
vi.mock('../core/session', () => ({ Failure: class Failure extends Error {} }))

describe('sleep logs', () => {
	it('starts from the wake date and keeps suggested times in the account zone', () => {
		const now = new Date('2024-12-31T16:05:00Z')
		expect(initialTimes('night', '2025-01-01', 'Asia/Shanghai', now)).toEqual({
			start: '2024-12-31T23:00',
			end: '2025-01-01T00:05',
		})
		expect(initialTimes('nap', '2024-02-29', 'Asia/Shanghai', now)).toEqual({
			start: '2024-02-29T13:00',
			end: '2024-02-29T13:30',
		})
	})
	it('counts real elapsed minutes across DST and rejects ambiguous, missing and future times', () => {
		const zone = 'America/New_York'
		const now = Date.parse('2025-01-01T05:00:00Z')
		expect(elapsed('2024-03-09T23:00', '2024-03-10T07:00', zone, now)).toBe(420)
		expect(elapsed('2024-11-02T23:00', '2024-11-03T07:00', zone, now)).toBe(540)
		expect(elapsed('2024-11-03T01:10', '2024-11-03T07:00', zone, now)).toBe('wellness_time_invalid')
		expect(elapsed('2024-03-10T02:10', '2024-03-10T07:00', zone, now)).toBe('wellness_time_invalid')
		expect(elapsed('2024-12-31T23:59', '2025-01-01T00:01', zone, now)).toBe('wellness_time_future')
		expect(elapsed('2024-12-30T00:00', '2025-01-01T00:00', zone, now)).toBe(2880)
		expect(elapsed('2024-12-29T23:59', '2025-01-01T00:00', zone, now)).toBe('wellness_sleep_duration')
		expect(elapsed('2024-12-31T23:00', '2024-12-31T22:00', zone, now)).toBe('wellness_sleep_duration')
	})
	it('retains gaps and excludes unlogged dates from daily averages', () => {
		const item = {
			day: '2024-02-29',
			duration_minutes: 510,
			night_minutes: 460,
			nap_minutes: 30,
			count: 3,
			quality: 4,
		}
		const days = [item, { ...item, day: '2024-02-01' }, { ...item, day: '2024-03-02', duration_minutes: 600 }]
		const week = sleepTrend(days, '2024-03-02', 7)
		expect(week.series).toHaveLength(7)
		expect(week.series.at(-3)).toMatchObject({ day: item.day, night: 460, nap: 30, other: 20 })
		expect(week.series.at(-2)?.minutes).toBe(0)
		expect(week.average).toBe(555)
		expect(week.ceiling).toBe(720)
		expect(sleepTrend(days, '2024-03-01', 30).logged).toBe(2)
		expect(sleepTrend([], '2024-03-01', 7).average).toBeNull()
	})
	it('labels short intervals and localized conflicts', () => {
		expect(sleepLabel('nap', true)).toBe('小睡')
		expect(duration(450, false)).toBe('7h 30m')
		expect(duration(22, true)).toBe('22 分')
		expect(sleepIssue('wellness_sleep_overlap', true)).toContain('重叠')
		expect(sleepIssue('wellness_sleep_overlap', false)).toContain('overlaps')
	})
})
