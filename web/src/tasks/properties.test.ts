import { describe, it, expect } from 'vitest'
import { sameProgress } from './periods'
import { changes, initialize, switchDay, reminder, newReminder, setReminderTime } from './properties'
import { zoned, EMPTY } from '../views/schedule'
const z = zoned('America/New_York')
describe('task scheduling edits', () => {
	it('changes only intended fields, preserving milliseconds and fractional progress', () => {
		const task = {
			start_date: '2026-03-08T01:00:00.234Z',
			percent_done: 0.555,
			repeat_mode: 1,
			repeat_after: 30,
		}
		const draft = initialize(task, z)
		expect(changes(draft, task, z)).toEqual({})
		draft.progress = 0
		expect(changes(draft, task, z)).toEqual({ percent_done: 0 })
	})
	it('stores the all day end exclusively across a DST boundary', () => {
		const t = { start_date: '2026-03-08T06:30:00Z', end_date: '2026-03-09T12:30:00Z' }
		const f = initialize(t, z)
		switchDay(f, true, z)
		expect(changes(f, t, z)).toEqual({
			all_day: true,
			all_day_start: '2026-03-08',
			all_day_end: '2026-03-10',
			start_date: EMPTY,
			end_date: EMPTY,
		})
		f.mode = 2
		f.repeat.unit = 60
		expect(changes(f, t, z)).toBe('delay')
	})
	it('rejects gaps, duplicates and relative reminders with no time', () => {
		const f = initialize({}, z)
		f.reminders.push(reminder(z))
		expect(changes(f, {}, z)).toBe('missing')
		f.dates.due_date = '2026-03-08T02:10'
		expect(changes(f, {}, z)).toBe('range')
		f.dates.due_date = '2026-03-08T03:10'
		expect(changes(f, {}, z)).toMatchObject({
			due_date: '2026-03-08T07:10:00.000Z',
			reminders: [{ relative_period: -600 }],
		})
		f.reminders.push(reminder(z))
		expect(changes(f, {}, z)).toBe('duplicate')
	})
	it('accepts reminders before reset and rejects those after', () => {
		const f = initialize({}, z)
		const entry = reminder(z, { relative_to: 'routine_period_end', relative_period: -3600 })
		f.reminders.push(entry)
		expect(changes(f, {}, z)).toEqual({
			reminders: [{ relative_to: 'routine_period_end', relative_period: -3600 }],
		})
		entry.sign = 1
		expect(changes(f, {}, z)).toBe('reminder')
	})
	it('retains both saved offsets and their precision when another reminder changes', () => {
		const first = { reminder: '2031-11-02T01:30:45.123456-04:00', relative_to: '', relative_period: 0 }
		const second = { reminder: '2031-11-02T06:30:45.987654Z', relative_to: '', relative_period: 0 }
		const task = { due_date: '2031-11-02T17:00:00Z', reminders: [first, second] }
		const draft = initialize(task, z)
		expect(draft.reminders.map((row) => row.at)).toEqual(['2031-11-02T01:30:45', '2031-11-02T01:30:45'])
		expect(draft.reminders.map((row) => row.selectedInstant)).toEqual([
			'2031-11-02T05:30:45.000Z',
			'2031-11-02T06:30:45.000Z',
		])
		expect(changes(draft, task, z)).toEqual({})
		const relative = { relative_to: 'due_date', relative_period: -86400 }
		draft.reminders.push(newReminder(draft, z))
		expect(changes(draft, task, z)).toEqual({ reminders: [first, second, relative] })
		draft.reminders.splice(0, 1)
		expect(changes(draft, task, z)).toEqual({ reminders: [second, relative] })
		const duplicate = reminder(z, {})
		setReminderTime(duplicate, '2031-11-02T01:30:45', z)
		duplicate.selectedInstant = '2031-11-02T06:30:45.000Z'
		draft.reminders.push(duplicate)
		expect(changes(draft, task, z)).toBe('duplicate')
	})
	it('requires an explicit offset for a new repeated time and rejects a skipped time', () => {
		const draft = initialize({}, z)
		const row = newReminder(draft, z)
		draft.reminders.push(row)
		setReminderTime(row, '2031-11-02T01:30:17', z)
		expect(changes(draft, {}, z)).toBe('reminder')
		row.selectedInstant = '2031-11-02T06:30:17.000Z'
		expect(changes(draft, {}, z)).toEqual({
			reminders: [{ reminder: '2031-11-02T06:30:17.000Z', relative_to: '', relative_period: 0 }],
		})
		setReminderTime(row, '2031-03-09T02:05:17', z)
		expect(row.selectedInstant).toBe('')
		expect(changes(draft, {}, z)).toBe('reminder')
		setReminderTime(row, '2031-11-02T03:30', z)
		expect(changes(draft, {}, z)).toEqual({
			reminders: [{ reminder: '2031-11-02T08:30:00.000Z', relative_to: '', relative_period: 0 }],
		})
	})
	it('does not rebase a typed total over another period, revision or concurrent change', () => {
		const old = {
			date: '2026-01-01',
			revision: 4,
			current_amount: 2,
			completed_at: '2026-01-01T04:12:33.780254Z',
		}
		expect(sameProgress(old, { ...old })).toBe(true)
		expect(sameProgress(undefined, {})).toBe(false)
		for (const edit of [
			{ date: '2026-01-08' },
			{ revision: 5 },
			{ current_amount: 3 },
			{ completed_at: '2026-01-01T04:12:33.780256Z' },
		])
			expect(sameProgress(old, { ...old, ...edit })).toBe(false)
	})
	it('unsets civil dates and reminders explicitly', () => {
		const t = {
			all_day: true,
			all_day_start: '2028-02-29',
			all_day_end: '2028-03-01',
			reminders: [{ reminder: '2028-02-29T05:30:00Z' }],
		}
		const f = initialize(t, z)
		switchDay(f, false, z)
		f.reminders = []
		expect(changes(f, t, z)).toEqual({ all_day: false, all_day_start: '', all_day_end: '', reminders: [] })
	})
})
