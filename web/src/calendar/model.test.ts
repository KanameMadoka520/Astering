import { describe, it, expect } from 'vitest'
import { draft, prepare } from './draft'
import { calendarSegments } from './calendar'
import { displayPreferences, eventTime, horizontalDayStep, link, monthKey, occupied, options } from './model'
import { criteria, time, presets, grouped, upcomingPreferences } from './upcoming'

describe('Calendar navigation and display', () => {
	it('ignores malformed links and keeps a deep-linked slot until the selected day changes', () => {
		const url = new URL(
			'https://example.test/calendar?date=2026-03-01&view=week&selected=2026-02-01&at=08:35&zoom=1000&days=3&important=1&project=3',
		)
		const parsed = options(url.searchParams, '2026-04-04', 'agenda', 1, 'zh-CN')
		expect(parsed).toMatchObject({ selected: '2026-03-01', at: '08:35', zoom: 250, days: 3, project: 3 })
		expect(link(url, { density: 'compact' }, parsed)).toContain('at=08%3A35')
		expect(link(url, { date: '2026-06-07' }, parsed)).not.toContain('at=')
		const bad = options(
			new URLSearchParams('date=2025-02-29&view=z&days=91&at=29:00&project=-1&zoom=abc'),
			'2026-04-04',
			'agenda',
			0,
			'en',
		)
		expect(bad).toMatchObject({
			date: '2026-04-04',
			view: 'agenda',
			days: 7,
			project: undefined,
			at: '',
			zoom: 100,
		})
	})
	it('uses account display defaults without overriding shared dates and options', () => {
		const saved = displayPreferences({
			view: 'week',
			days: 14,
			lunar: false,
			fold: true,
			hideDone: false,
			compact: true,
			zoom: 515,
			project: 12,
			selected: '2026-02-28',
		})
		const read = (query = '') =>
			options(new URLSearchParams(query), '2026-04-04', 'agenda', 1, 'zh-CN', saved)
		expect(read()).toMatchObject({
			view: 'week',
			days: 14,
			lunar: false,
			fold: true,
			hideDone: false,
			compact: true,
			zoom: 250,
		})
		expect(read().project).toBeUndefined()
		expect(read().selected).toBe('2026-04-04')
		expect(read('view=day&lunar=1&days=3&density=normal&zoom=125&done=hide')).toMatchObject({
			view: 'day',
			lunar: true,
			days: 3,
			compact: false,
			zoom: 125,
			hideDone: true,
		})
		expect(displayPreferences({ zoom: '90', view: 'bad', days: 99 })).toMatchObject({
			zoom: undefined,
			view: undefined,
			days: undefined,
		})
	})
	it.each([
		{ rtl: false, left: '2024-02-29', right: '2024-03-02', step: 1 },
		{ rtl: true, left: '2024-03-02', right: '2024-02-29', step: -1 },
	])('moves focus along visual columns (RTL $rtl)', ({ rtl, left, right, step }) => {
		const date = '2024-03-01'
		expect(monthKey(date, 'ArrowLeft', 1, rtl)).toBe(left)
		expect(monthKey(date, 'ArrowRight', 1, rtl)).toBe(right)
		expect(horizontalDayStep('ArrowRight', rtl)).toBe(step)
		expect(horizontalDayStep('ArrowLeft', rtl)).toBe(-step)
		expect(horizontalDayStep('ArrowUp', rtl)).toBe(0)
		expect(monthKey(date, 'ArrowUp', 1, rtl)).toBe('2024-02-23')
		expect(monthKey(date, 'Home', 1, rtl)).toBe('2024-02-26')
		expect(monthKey(date, 'End', 1, rtl)).toBe('2024-03-03')
		expect(monthKey(date, 'Delete', 1, rtl)).toBeUndefined()
	})
	it('counts overlaps once, independent due dates and all-day spans add no fabricated busy time', () => {
		const start = (hour: string) => '2026-04-04T' + hour + ':00Z'
		const day = { date: '2026-04-04', start_at: start('00:00'), end_at: '2026-04-05T00:00:00Z' }
		const events = calendarSegments(
			[
				{ id: 1, start_date: start('09:00'), end_date: start('10:30') },
				{ id: 2, start_date: start('09:45'), end_date: start('11:00') },
				{ id: 3, due_date: start('16:00') },
				{ id: 4, all_day: true, all_day_start: day.date, all_day_end: '2026-04-05' },
				{ id: 5, start_date: start('23:30'), end_date: '2026-04-05T01:00:00Z' },
			],
			[day],
		).get(day.date)!
		expect(occupied(events)).toEqual({
			minutes: 150,
			bands: [
				{ start: 540, end: 660 },
				{ start: 1410, end: 1440 },
			],
		})
		expect(eventTime(events.at(-1)!, 'UTC', 'en')).toBe('23:30–24:00 →')
		expect(eventTime(events[0], 'UTC', 'zh-CN')).toBe('全天')
	})
})

describe('Task schedule payload', () => {
	it('preserves independent reminders and escapes multiline text', () => {
		const form = draft({ date: '2026-10-28' }, 19)
		form.title = '  远程协调  '
		form.dates.absolute = '2026-10-28T08:30'
		form.notes = '先把 <标题> & 正文写下\n\n然后检查'
		form.reminders = [{ relative_period: -120, relative_to: 'start_date' }]
		expect(prepare(form, 'Asia/Shanghai')).toMatchObject({
			title: '远程协调',
			project_id: 19,
			start_date: '2026-10-28T01:00:00.000Z',
			end_date: '2026-10-28T02:00:00.000Z',
			description: '<p>先把 &lt;标题&gt; &amp; 正文写下</p><p><br></p><p>然后检查</p>',
			reminders: [form.reminders[0], { reminder: '2026-10-28T00:30:00.000Z' }],
		})
	})
	it('requires an explicit offset on fallback, disallows nonexistent spring instants', () => {
		const form = draft({ date: '2026-11-01', start: '2026-11-01T01:30', end: '2026-11-01T02:30' }, 19)
		const zone = 'America/New_York'
		expect(prepare(form, zone)).toBe('offset')
		form.offset.start = '2026-11-01T06:30:00.000Z'
		expect(prepare(form, zone)).toMatchObject({
			start_date: form.offset.start,
			end_date: '2026-11-01T07:30:00.000Z',
		})
		form.dates.start = '2026-03-08T02:30'
		expect(prepare(form, zone)).toBe('offset')
	})
	it('accepts inclusive all-day inputs, disallows a missing reminder anchor and fractional repeat intervals', () => {
		const form = draft({ date: '2028-02-29', allDay: true }, 12)
		form.repeat = { mode: 'regular', number: 1, unit: 'hour' }
		expect(prepare(form, 'UTC')).toBe('repeat')
		form.repeat.unit = 'week'
		form.reminders = [{ relative_period: 0, relative_to: 'start_date' }]
		expect(prepare(form, 'UTC')).toBe('relative')
		form.reminders[0].relative_to = 'due_date'
		expect(prepare(form, 'UTC')).toBe('due')
		form.dates.due = '2028-03-02T09:00'
		expect(prepare(form, 'UTC')).toMatchObject({
			all_day: true,
			all_day_start: '2028-02-29',
			all_day_end: '2028-03-01',
			repeat_after: 604800,
			repeat_mode: 0,
		})
	})
})

describe('Upcoming dates and filters', () => {
	const now = Date.parse('2026-03-07T17:34:12.005Z')
	const zone = 'America/New_York'
	it('resolves all preset ranges in account time and keeps the wall time over DST', () => {
		for (const preset of presets) {
			const opts = criteria(new URLSearchParams({ from: preset[3], to: preset[4] }), now, zone, 1)
			expect(opts.valid).toBe(true)
			expect(opts.preset).toBe(preset[0])
		}
		expect(time('now+7d', now, zone, 1)).toBe('2026-03-14T16:34:12.005Z')
		expect(time('now/w', now, zone, 1)).toBe('2026-03-02T05:00:00.000Z')
		expect(time('now/w', now, zone, 0)).toBe('2026-03-01T05:00:00.000Z')
		expect(time('now/d+2d', now, zone, 0)).toBe('2026-03-09T04:00:00.000Z')
	})
	it('remembers a named range and display options without syncing custom dates or labels', () => {
		const saved = upcomingPreferences({
			preset: 'next30Days',
			showNulls: true,
			showOverdue: true,
			labels: [34],
		})
		const read = (query = '') => criteria(new URLSearchParams(query), now, zone, 1, saved)
		expect(read()).toMatchObject({ preset: 'next30Days', showNulls: true, showOverdue: true, labels: [] })
		expect(read('from=2026-03-08&to=2026-03-10&showNulls=false&labels=34')).toMatchObject({
			preset: 'custom',
			showNulls: false,
			showOverdue: true,
			labels: [34],
		})
	})
	it('keeps a relative window when its end lands in a skipped local hour', () => {
		const before = Date.parse('2026-03-01T07:30:12.005Z')
		expect(time('now+7d', before, zone, 1)).toBe('2026-03-08T07:30:12.005Z')
		expect(time('2026-09-06', before, 'America/Santiago', 1)).toBe('2026-09-06T04:00:00.000Z')
		expect(time('now/d', Date.parse('2026-09-06T15:00:00.000Z'), 'America/Santiago', 1)).toBe(
			'2026-09-06T04:00:00.000Z',
		)
	})
	it('sanitizes labels and invalid dates, groups empty sentinels independently', () => {
		const opts = criteria(
			new URLSearchParams('from=2026-02-29&labels=1,2,-3&labels=1&labels=oops&page=0'),
			now,
			zone,
			0,
		)
		expect(opts).toMatchObject({ valid: false, labels: [1, 2], page: 1 })
		expect(
			grouped(
				[
					{ id: 1, due_date: '0001-01-01T00:00:00Z' },
					{ id: 2, due_date: '2026-03-07T02:00:00Z' },
					{ id: 3, due_date: '2026-03-07T18:00:00Z' },
				],
				zone,
				'2026-03-07',
			).map((g) => g[0]),
		).toEqual(['!', '2026-03-07', 'none'])
	})
})
