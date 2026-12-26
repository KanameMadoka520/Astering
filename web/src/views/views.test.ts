import { describe, it, expect } from 'vitest'
import { axis, zoned, geometry, EMPTY } from './schedule'
import { headerSort, initial, parse, taskParams, viewPath, preferences } from './filters'
import { between } from './order'
import { hierarchy, groupRows } from '../board/hierarchy'
import { connections, plot } from './relations'

describe('Project views', () => {
	it('serializes independent Gantt windows and includes the entire final day', () => {
		const base = initial('gantt', '2026-03-16', {}, { field: 'index', order: 'desc' })
		const values = parse(
			new URLSearchParams('dateFrom=2026-03-01&dateTo=2026-03-31&showTasksWithoutDates=true&page=3'),
			base,
		)
		const payload = taskParams('gantt', values, 'Asia/Shanghai')
		expect(payload).toMatchObject({
			page: 3,
			per_page: 50,
			filter_include_nulls: true,
			sort_by: ['start_date', 'done', 'id'],
			filter_timezone: 'Asia/Shanghai',
		})
		expect(payload.filter).toContain('due_date < "2026-04-01"')
		expect(payload.filter).toContain('all_day_end > "2026-03-01"')
		expect(viewPath(7, 9, 'gantt', values)).toBe(
			'/projects/7/9?page=3&dateFrom=2026-03-01&dateTo=2026-03-31&showTasksWithoutDates=true',
		)
	})
	it('preserves ordered table fields and can remove a secondary sort', () => {
		const base = initial('table', '2026-03-16', {}, { field: 'index', order: 'desc' })
		const next = { ...base, ...headerSort(base, 'priority', true) }
		const url = viewPath(9, 7, 'table', next)
		const restored = parse(new URL(url, 'https://localhost').searchParams, base)
		expect(taskParams('table', restored, 'GMT')).toMatchObject({
			sort_by: ['index', 'priority'],
			order_by: ['desc', 'desc'],
		})
		const asc = headerSort(restored, 'priority', true)
		expect(asc.more).toEqual([{ field: 'priority', order: 'asc' }])
		expect(headerSort(asc, 'priority', true).more).toEqual([])
	})
	it('keeps fixed filters, invalid query cannot alter sort field or duration', () => {
		const base = initial(
			'list',
			'2026-03-16',
			{ filter: { filter: 'done = false' } },
			{ field: 'index', order: 'desc' },
		)
		const params = parse(
			new URLSearchParams('dateFrom=2026-02-29&dateTo=2026-03-01&sort_by=evil&page=-3&status=done'),
			base,
		)
		expect(params).toMatchObject({
			dateFrom: '2026-03-01',
			page: 1,
			field: 'position',
			order: 'asc',
			status: 'open',
		})
		expect(taskParams('list', params, 'GMT').filter).toBe('done = false')
	})
	it('preserves legacy table columns while isolating new choices by account', () => {
		const state = new Map([['tableViewColumns', '{"priority":true,"title":true}']])
		const storage = () => ({
			getItem: (k: string) => state.get(k) ?? null,
			setItem: (k: string, v: string) => state.set(k, v),
		})
		const pref = preferences(storage, 1, 7)
		expect(pref.columns).toEqual(['title', 'priority'])
		pref.save(['index'], 'title', 'asc')
		expect(preferences(storage, 1, 7)).toMatchObject({ columns: ['index'], field: 'title' })
		expect(preferences(storage, 2, 7).columns).toEqual(['title', 'priority'])
		expect(
			preferences(
				() => {
					throw Error('Storage disabled')
				},
				2,
				7,
			).columns,
		).toContain('title')
	})
	it('guards manual page boundary ordering and avoids duplicate positions', () => {
		const tasks = [
			{ id: 1, position: 30 },
			{ id: 2, position: 40 },
			{ id: 3, position: 50 },
		]
		expect(between(tasks[1], tasks, 0, { id: 5, position: 20 })).toBe(25)
		expect(between(tasks[0], tasks, 2, undefined, { id: 6, position: 60 })).toBe(55)
		expect(between(tasks[1], tasks, 1)).toBeUndefined()
		expect(between(tasks[1], tasks, 0, { id: 5, position: 30 })).toBeUndefined()
	})
})

describe('Schedule civil timestamps', () => {
	const clock = zoned('Asia/Shanghai')
	it('converts only changed fields, preserves seconds and UTC offset', () => {
		const task = {
			start_date: '2026-03-01T10:14:32.001Z',
			end_date: '2026-03-09T15:00:00Z',
			due_date: '2026-03-10T00:00:00Z',
		}
		const input = clock.draft(task)
		expect(input.start_date).toBe('2026-03-01T18:14:32')
		expect(clock.changes({ ...input, due_date: '' }, task)).toEqual({ due_date: EMPTY })
		expect(clock.slide(task, 1, 'all')).toEqual({
			start_date: '2026-03-02T10:14:32.000Z',
			end_date: '2026-03-10T15:00:00.000Z',
		})
		expect(clock.slide(task, 10, 'start_date')).toBeUndefined()
	})
	it('will not silently shift daylight-saving gaps or ambiguous wall times', () => {
		const zone = zoned('America/New_York')
		expect(zone.utc('2026-03-08T02:05')).toBeUndefined()
		expect(zone.utc('2026-11-01T01:05')).toBeUndefined()
		expect(zone.utc('2026-03-08T03:05')).toBe('2026-03-08T07:05:00.000Z')
	})
	it('uses exclusive all-day ends, no synthetic bars, and bounded axis length', () => {
		const from = '2026-03-01',
			to = '2026-03-10'
		expect(
			geometry({ all_day: true, all_day_start: from, all_day_end: '2026-03-03' }, clock, from, to).bar,
		).toMatchObject({ width: 20 })
		const due = geometry({ due_date: '2026-03-03T11:00:00Z' }, clock, from, to)
		expect(due.deadline).toBe(25)
		expect(due.bar).toBeUndefined()
		expect(axis('1970-01-01', '9998-12-31').columns.length).toBeLessThanOrEqual(128)
	})
	it('moves all-day ranges without applying the account offset or moving independent deadlines', () => {
		const task = {
			all_day: true,
			all_day_start: '2026-03-05',
			all_day_end: '2026-03-08',
			due_date: '2026-03-09T05:10:00Z',
		}
		expect(clock.draft(task).end_date).toBe('2026-03-07')
		expect(clock.slide(task, 1, 'all')).toEqual({ all_day_start: '2026-03-06', all_day_end: '2026-03-09' })
		expect(clock.slide(task, -4, 'end_date')).toBeUndefined()
	})
	it('joins dependencies only within the visible page and folds to a visible ancestor', () => {
		const stamp = { due_date: '2026-03-03T11:00:00Z' }
		const tasks = [
			{ id: 1, ...stamp },
			{ id: 2, ...stamp, related_tasks: { parenttask: [{ id: 1 }], blocking: [{ id: 3 }, { id: 4 }] } },
			{ id: 3, ...stamp },
		]
		const index = hierarchy([{ id: 7, tasks }])
		const grouped = groupRows(tasks, index, index.display, new Set(['7:1']), 7)
		const lines = plot(grouped.rows, clock, '2026-03-01', '2026-03-31')
		expect(connections(lines, tasks, index, 1000, 70).map((e) => e.key)).toEqual(['1-3-blocking'])
	})
})
