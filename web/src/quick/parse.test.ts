import { describe, expect, it } from 'vitest'
import { parse } from './parse'
const now = Date.parse('2026-12-30T23:45:00Z')
const prefs = {
	timezone: 'Asia/Shanghai',
	frontend_settings: {
		default_due_time: '09:45',
		quick_add_default_reminders: [
			{ relative_period: -900 },
			{ relative_period: 0 },
			{ relative_period: -900 },
		],
	},
}
const first = (s: string) => parse([s], prefs, now)?.rows[0]
describe('Quick entry', () => {
	it('does not alter plain text, numeric ranges, quoted prefixes and magic-only rows', () => {
		for (const s of [
			'The 9/11 Report',
			'name@domain.test',
			'2nd Floor',
			'I like  math + code',
			'31.12.2026 - 01.01.2027',
			'@sample !5 +Project *one today',
			'*all',
			'Check !42',
			'Plan “#group”',
		])
			expect(first(s), s).toBeUndefined()
		expect(first('"Check +sample !5"')).toEqual({
			source: '"Check +sample !5"',
			task: { title: 'Check +sample !5' },
			labels: [],
			people: [],
		})
	})
	it('supports both personal syntaxes, quoted names and disabled parsing', () => {
		const s = 'Inspect *"first room" *"FIRST ROOM" +\'Red Sky\' @Kai !3'
		expect(first(s)).toMatchObject({
			task: { title: 'Inspect', priority: 3 },
			labels: ['first room'],
			project: 'Red Sky',
			people: ['Kai'],
		})
		expect(
			parse(['Inspect @"first room" #"Red Sky" +Kai !3'], {
				frontend_settings: { quick_add_magic_mode: 'todoist' },
			})?.rows[0],
		).toMatchObject({
			task: { title: 'Inspect', priority: 3 },
			labels: ['first room'],
			project: 'Red Sky',
			people: ['Kai'],
		})
		expect(parse([s], { frontend_settings: { quick_add_magic_mode: 'disabled' } })).toBeUndefined()
	})
	it('keeps literal rows in mixed batches', () => {
		const raw = ['one', 'two !0', 'three  four', '+room !2']
		const rows = parse(raw, prefs, now)!.rows
		expect(rows.map((r) => r.task.title)).toEqual(['one', 'two', 'three  four', '+room !2'])
		expect(rows.map((r) => r.source)).toEqual(raw)
	})
	it('respects account zone, exact civil times and reminder offsets', () => {
		expect(first('检查 明天 下午3点半 每周 !4')?.task).toEqual({
			title: '检查',
			priority: 4,
			due_date: '2027-01-01T07:30:00.000Z',
			repeat_after: 604800,
			repeat_mode: 0,
			reminders: [
				{ relative_period: -900, relative_to: 'due_date' },
				{ relative_period: 0, relative_to: 'due_date' },
			],
		})
		expect(first('检查 每月')?.task).toMatchObject({ due_date: '2026-12-31T01:45:00.000Z', repeat_mode: 1 })
		expect(first('Deliver !2')?.task.reminders).toBeUndefined()
	})
	it.each([
		['tomorrow', '2027-01-01T01:45:00.000Z'],
		['tonight', '2026-12-31T13:00:00.000Z'],
		['at 12 am', '2026-12-30T16:00:00.000Z'],
		['today @ 12pm', '2026-12-31T04:00:00.000Z'],
		['end of month', '2026-12-31T01:45:00.000Z'],
		['next month', '2027-01-31T01:45:00.000Z'],
		['in 2 months', '2027-02-28T01:45:00.000Z'],
		['in 3 hours', '2026-12-31T02:45:00.000Z'],
		['in 2 weeks', '2027-01-14T01:45:00.000Z'],
		['this weekend', '2027-01-02T01:45:00.000Z'],
		['下周一', '2027-01-04T01:45:00.000Z'],
		['next Monday', '2027-01-04T01:45:00.000Z'],
		['1/5/27', '2027-01-05T01:45:00.000Z'],
		['1/28', '2027-01-28T01:45:00.000Z'],
		['14.01.2027', '2027-01-14T01:45:00.000Z'],
		['Feb 1', '2027-02-01T01:45:00.000Z'],
		['1st November', '2027-11-01T01:45:00.000Z'],
		['2027-02-15 at 2:30 pm', '2027-02-15T06:30:00.000Z'],
		['明天 14:31', '2027-01-01T06:31:00.000Z'],
	])('resolves %s', (s, due_date) => {
		expect(first('Review ' + s)?.task).toMatchObject({ title: 'Review', due_date })
	})
	it.each([
		['hourly', 3600],
		['each two weeks', 1209600],
		['every five hours', 18000],
		['每隔 3 天', 259200],
		['yearly', 31536000],
	])('handles recurrence %s', (s, repeat_after) => {
		expect(first('Review ' + s)?.task).toMatchObject({ title: 'Review', repeat_after })
	})
	it('rejects invalid date, local gaps, ambiguous time, repeat or conflicting targets', () => {
		for (const s of ['2026-02-30', 'today at 24:05', 'today at 13pm', 'today at 12:98'])
			expect(first('Review ' + s)?.issue).toBe('date')
		for (const s of ['2026-03-08 at 2:30', '2026-11-01 at 1:15'])
			expect(parse(['Review ' + s], { timezone: 'America/New_York' }, now)?.rows[0].issue).toBe('date')
		expect(first('Review every 11 years')?.issue).toBe('repeat')
		expect(first('Review +alpha +beta')?.issue).toBe('conflict')
	})
})
