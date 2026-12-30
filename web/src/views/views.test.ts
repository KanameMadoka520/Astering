import { afterEach, describe, it, expect, vi } from 'vitest'
import { axis, zoned, geometry, EMPTY } from './schedule'
import { headerSort, initial, parse, taskParams, viewPath, viewDisplay } from './filters'
import { between, listOrder } from './order'
import { hierarchy, groupRows } from '../board/hierarchy'
import { connections, plot } from './relations'
import { localParents, pageTasks, parentInfo, projectLabel } from './tree'
import { movedPosition } from './layouts'

import type { Session } from '../core/session'
import { cloudValue, saveCloud } from '../core/cloudPreferences'
import { projectViewPreference, rememberProjectView } from './memory'

const owner = (id: number, guest = false) =>
	({ user: { id }, signal: new AbortController().signal, guest: guest ? 1 : undefined }) as Session

afterEach(() => {
	vi.unstubAllGlobals()
})

describe('Project views', () => {
	it('keeps list order separate from table, grouping and explicit legacy links', () => {
		const account = owner(1)
		const pref = viewDisplay(account, 3, 7)
		pref.save({ listOrder: { field: 'due_date', order: 'asc' } })
		pref.save({ columns: ['title'], sort: [{ field: 'priority', order: 'desc' }] })
		pref.save({ grouped: false })
		const saved = viewDisplay(account, 3, 7).load()
		const view = { project_id: 3 }
		const list = initial('list', '2026-03-16', view, saved)
		expect(saved.grouped).toBe(false)
		expect(list).toMatchObject({ field: 'due_date', order: 'asc' })
		expect(initial('table', '2026-03-16', view, saved)).toMatchObject({ field: 'priority', order: 'desc' })
		expect(initial('list', '2026-03-16', { project_id: -3 }, saved).field).toBe('position')
		expect(viewDisplay(owner(2), 3, 7).load().listOrder).toBeUndefined()
		expect(viewDisplay(account, 3, 6).load().listOrder).toBeUndefined()
		const shared = (query: string) => parse(new URLSearchParams(query), list)
		expect(shared('sort=title:desc')).toMatchObject({ field: 'title', order: 'desc' })
		expect(viewPath(3, 7, 'list', { ...list, q: 'sample' }, { includeSort: false })).toBe(
			'/projects/3/7?q=sample',
		)
		expect(shared('sort=priority:desc&sort_by=title')).toMatchObject({ field: 'title', order: 'asc' })
		expect(shared('sort=position:desc')).toMatchObject({ field: 'position', order: 'asc' })
		for (const bad of ['__proto__:asc', 'priority:x', 'title:desc:asc'])
			expect(shared('sort=' + bad)).toEqual(list)
	})
	it('round trips shared .81 searches and joins a status without changing expression precedence', () => {
		const defaults = initial('table', '2026-03-16', {}, { field: 'index', order: 'desc' })
		const filter = 'due_date < now || priority > 2'
		const params = parse(
			new URLSearchParams({ filter, s: 'Test', filter_include_nulls: 'true', status: 'done' }),
			defaults,
		)
		const restored = parse(
			new URL(viewPath(7, 4, 'table', params), 'https://example.invalid').searchParams,
			defaults,
		)
		expect(restored).toMatchObject({ q: 'Test', expression: filter, includeNulls: true })
		expect(taskParams('table', restored, 'UTC')).toMatchObject({
			filter: '(' + filter + ') && done = true',
			q: 'Test',
			filter_include_nulls: true,
		})
		expect(parse(new URLSearchParams('filter_include_nulls=true&q=New&s=Old'), defaults)).toMatchObject({
			q: 'New',
			includeNulls: false,
		})
	})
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
			filter_include_nulls: false,
			sort_by: ['start_date', 'done', 'id'],
			filter_timezone: 'Asia/Shanghai',
		})
		expect(payload.filter).toContain('due_date < "2026-04-01"')
		expect(payload.filter).toContain('all_day_end > "2026-03-01"')
		expect(payload.filter).toContain('start_date != null && start_date <= "2026-03-01"')
		expect(payload.filter).toContain(
			'all_day = false && start_date = null && end_date = null && due_date = null',
		)
		expect(
			taskParams('gantt', { ...values, showTasksWithoutDates: false }, 'Asia/Shanghai').filter,
		).not.toContain('due_date = null')
		expect(viewPath(7, 9, 'gantt', values)).toBe(
			'/projects/7/9?page=3&dateFrom=2026-03-01&dateTo=2026-03-31&showTasksWithoutDates=true',
		)
	})
	it('expands only grouped lists and Gantt and remembers choices per account and view', () => {
		const values = initial('list', '2026-03-16', {}, { field: 'index', order: 'desc' })
		expect(taskParams('list', values, 'GMT', true).expand).toContain('subtasks')
		expect(taskParams('list', values, 'GMT').expand).not.toContain('subtasks')
		expect(taskParams('table', values, 'GMT', true).expand).not.toContain('subtasks')
		expect(taskParams('gantt', values, 'GMT').expand).toContain('subtasks')
		const account = owner(1)
		const pref = viewDisplay(account, 3, 7)
		expect(pref.load().grouped).toBe(true)
		pref.save({ grouped: false })
		expect(viewDisplay(account, 3, 7).load().grouped).toBe(false)
		expect(viewDisplay(owner(2), 3, 7).load().grouped).toBe(true)
		expect(viewDisplay(account, 4, 7).load().grouped).toBe(true)
		expect(viewDisplay(account, 3, 8).load().grouped).toBe(true)
	})
	it('keeps one occurrence per page with the local branch and every visible parent', () => {
		const first = { id: 1, title: 'Root A' },
			second = { id: 2, title: 'Root B' }
		const child = { id: 3, related_tasks: { parenttask: [first, second] } }
		const rows = pageTasks([first, second, child, child, { id: 0 }, {}])
		expect(rows.map((t) => t.id)).toEqual([1, 2, 3])
		const tree = hierarchy([{ id: 4, tasks: rows }])
		expect(localParents(rows, tree).get(3)).toBe(1)
		expect(parentInfo(tree, 3, false)).toEqual({ count: 2, label: 'Parents · Root A / Root B' })
		const later = pageTasks([second, child, child])
		expect(localParents(later, tree).get(3)).toBe(2)
		expect(
			groupRows(later, tree, localParents(later, tree), new Set(), 4).rows.map((r) => [r.task.id, r.depth]),
		).toEqual([
			[2, 0],
			[3, 1],
		])
	})
	it('uses the actual project instead of naming a filter as the source', () => {
		const item = { project_id: 7 },
			project = { id: 7, title: 'Source' },
			filter = { id: -4, title: 'Personal filter' }
		expect(projectLabel(item, project)).toBe('Source')
		expect(projectLabel(item, filter, new Map([[7, project]]))).toBe('Source')
		expect(projectLabel(item, filter)).toBe('#7')
		expect(projectLabel(item, filter, new Map([[7, { id: 8, title: 'Unknown' }]]))).toBe('#7')
		expect(projectLabel({}, filter)).toBe('—')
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
	it('migrates only owned view settings and updates display fields independently', () => {
		const state = new Map([
			['tableViewColumns', '{"priority":true}'],
			['astering-table:v1:1:7', '{"columns":["title"],"sort":{"priority":"desc","title":"asc"}}'],
			['astering-list:v1:1:9', 'false'],
		])
		vi.stubGlobal('localStorage', { getItem: (key: string) => state.get(key) ?? null })
		const account = owner(1)
		const prefs = viewDisplay(account, 3, 7)
		expect(prefs.load()).toMatchObject({
			columns: ['title'],
			field: 'priority',
			order: 'desc',
			more: [{ field: 'title', order: 'asc' }],
		})
		expect(viewDisplay(account, 3, 9).load().grouped).toBe(false)
		expect(viewDisplay(owner(2), 3, 7).load()).toMatchObject({
			columns: ['index', 'done', 'title', 'labels', 'assignees', 'dueDate'],
		})
		const seen = vi.fn()
		const stop = prefs.watch(seen)
		expect(seen).not.toHaveBeenCalled()
		saveCloud(account, 'project.view-display', { '3:7': { ganttZoom: 3 } })
		prefs.save({ columns: ['index'] })
		expect(seen).toHaveBeenLastCalledWith(expect.objectContaining({ columns: ['index'], ganttZoom: 3 }))
		stop()
		expect(viewDisplay(account, 3, 7).load()).toMatchObject({ columns: ['index'], field: 'priority' })
	})

	it('limits cloud view records and verifies that the remembered view is still authorized', () => {
		const account = owner(3)
		for (let project = 1; project <= 45; project++) {
			viewDisplay(account, project, 1).save({ combineColumns: true })
			rememberProjectView(account, { id: project, views: [{ id: 1 }] }, 1)
		}
		expect(Object.keys(cloudValue(account, 'project.view-display') as object)).toHaveLength(40)
		expect(Object.keys(cloudValue(account, 'project.views') as object)).toHaveLength(32)
		expect(projectViewPreference(account, { id: 45, views: [{ id: 1 }] })?.id).toBe(1)
		expect(projectViewPreference(account, { id: 45, views: [{ id: 4 }] })).toBeUndefined()
		expect(projectViewPreference(owner(4), { id: 45, views: [{ id: 1 }] })).toBeUndefined()
	})

	it('uses account visibility for undated Gantt tasks while explicit links retain precedence', () => {
		const defaults = initial(
			'gantt',
			'2026-03-16',
			{},
			{ field: 'index', order: 'desc', showTasksWithoutDates: true },
		)
		expect(parse(new URLSearchParams(), defaults).showTasksWithoutDates).toBe(true)
		const explicit = parse(new URLSearchParams('showTasksWithoutDates=false'), defaults)
		expect(explicit.showTasksWithoutDates).toBe(false)
		expect(viewPath(7, 9, 'gantt', explicit, { explicitUntimed: true })).toContain(
			'showTasksWithoutDates=false',
		)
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
	it('checks neighbours even when the moved card still lands at the requested index', () => {
		const tasks = [1, 2, 3, 4, 5].map((id) => ({ id, title: 'Private' }))
		const plan = listOrder(
			7,
			{ page: 1, per_page: 50, sort_by: ['position'], order_by: ['asc'] },
			tasks,
			5,
			2,
		)
		const order = (ids: number[]) => ids.map((id) => ({ id }))
		expect(plan.matches(order([1, 2, 5, 3, 4]))).toBe(true)
		expect(plan.matches(order([2, 1, 5, 3, 4]))).toBe(false)
		expect(plan.matches(order([1, 2, 5, 3]))).toBe(false)
		expect(plan.headers['X-Astering-List-Order']).not.toContain('Private')
		expect(() => listOrder(7, { q: 'Private' }, tasks, 5, 2)).toThrow()
	})
	it('passes only the ordered slice, completion filter and adjacent page boundary', () => {
		const query = {
			page: 2,
			per_page: 50,
			filter_timezone: 'Asia/Shanghai',
			sort_by: ['position', 'title'],
			order_by: ['asc', 'desc'],
			filter: 'done = false',
			expand: ['comment_count'],
		} as ReturnType<typeof taskParams>
		const plan = listOrder(-3, query, [{ id: 8 }, { id: 3 }], 3, 0, { id: 5 })
		const guard = JSON.parse(plan.headers['X-Astering-List-Order'])
		expect(guard).toEqual({ project_id: -3, task_ids: [8, 3], query: expect.any(String), to: 0, previous: 5 })
		const params = new URLSearchParams(guard.query)
		expect(params.getAll('sort_by')).toEqual(['position', 'title'])
		expect(params.getAll('order_by')).toEqual(['asc', 'desc'])
		expect(params.get('filter')).toBe('done = false')
		expect(params.get('filter_timezone')).toBe('Asia/Shanghai')
		expect(params.has('expand')).toBe(false)
	})
	it('moves a project view between actual neighbors without colliding on tied or exhausted positions', () => {
		const views = [100, 200, 300, 400].map((position, index) => ({ id: index + 1, position }))
		expect(movedPosition(views, 2, -1)).toBe(150)
		expect(movedPosition(views, 1, 1)).toBe(350)
		expect(movedPosition(views, 1, -1)).toBe(0)
		expect(movedPosition(views, 2, 1)).toBe(500)
		expect(movedPosition(views, 3, -3)).toBe(0)
		expect(movedPosition(views, 0, 3)).toBe(500)
		expect(movedPosition(views, 0, 2)).toBe(350)
		expect(movedPosition(views, 1, 0)).toBeUndefined()
		expect(movedPosition(views, 0, -1)).toBeUndefined()
		expect(
			movedPosition([{ position: 1 }, { position: 1 + Number.EPSILON }, { position: 3 }], 2, -1),
		).toBeUndefined()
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
