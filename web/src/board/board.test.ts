import type { Session } from '../core/session'
import { cloudValue, saveCloud } from '../core/cloudPreferences'
import { viewIdentity } from '../core/viewIdentity'
import { mayChangeRole, viewChanged, roleTarget } from './laneRole'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
	quickTitles,
	remainingSlots,
	blockedMove,
	completed,
	defaults,
	dropAnchor,
	dueTime,
	filterCards,
} from './cards'
import { focusScope, groupedProgress, groupRows, hierarchy, trail, type Card } from './hierarchy'
import { boardPreferences, clearBoardPreferences, preferences, storageKey } from './preferences'
import type { BoardProps } from './types'

const child = (id: number, ...parents: number[]): Card => ({
	id,
	project_id: 3,
	title: 'Task ' + id,
	related_tasks: { parenttask: parents.map((id) => ({ id, title: 'Parent ' + id })) },
})

describe('display hierarchy', () => {
	it('keeps task positions per column, deduplicates child counts, and never makes a reference actionable', () => {
		const parent = child(1)
		const first = { ...child(2, 1), done: true }
		const other = child(3, 1, 5)
		const firstLane = [first, child(7), other]
		const data = hierarchy([
			{ id: 8, tasks: firstLane },
			{ id: 9, tasks: [first, parent] },
		])
		expect(data.loaded.get(2)?.lanes).toEqual([8, 9])
		expect(data.progress.get(1)).toEqual({ done: 1, total: 2 })
		expect(data.progress.has(5)).toBe(false)
		const grouped = groupRows(firstLane, data, data.display, new Set(), 8)
		expect(grouped.rows.map((entry) => entry.key)).toEqual(['c1', 't2', 't3', 't7'])
		expect(grouped.rows[0].context).toBe(true)
		expect(grouped.rows[0].local).toEqual({ done: 1, total: 2 })
		expect(grouped.groups).toEqual(['8:1'])
		const folded = groupRows([first, parent], data, data.display, new Set(['8:1']), 9)
		expect(folded.rows.map((entry) => entry.key)).toEqual(['t1', 't2'])
		expect(
			groupRows(firstLane, data, data.display, new Set(['8:1']), 8).rows.map((entry) => entry.key),
		).toEqual(['c1', 't7'])
		expect(trail(data, 2)).toBe('Task 1')
	})
	it('compares direct child progress in each lane and across filtered, loaded cards', () => {
		const parent = { ...child(1), done: true, related_tasks: { subtask: [child(6)] } }
		const first = { ...child(2, 1, 5), done: true }
		const second = child(3, 1)
		const nested = { ...child(4, 2), done: true }
		const lanes = [
			{ id: 8, tasks: [first, parent, nested] },
			{ id: 9, tasks: [first, second] },
		]
		const index = hierarchy(lanes)
		const progress = groupedProgress(
			index,
			lanes.map((lane) => ({ lane, cards: lane.tasks })),
		)
		expect(progress.byLane.get(8)?.get(1)).toEqual({ done: 1, total: 1 })
		expect(progress.byLane.get(9)?.get(1)).toEqual({ done: 1, total: 2 })
		expect(progress.total.get(1)).toEqual({ done: 1, total: 2 })
		expect(progress.total.get(2)).toEqual({ done: 1, total: 1 })
		expect(progress.total.get(5)).toEqual({ done: 1, total: 1 })
		const filtered = groupedProgress(index, [{ lane: lanes[1], cards: [second] }])
		expect(filtered.total.get(1)).toEqual({ done: 0, total: 1 })
		expect(filtered.total.has(5)).toBe(false)
	})
	it('resolves cycles deterministically without modifying real relations or losing shared descendants', () => {
		const cards = [child(3, 2, 1), child(1, 3), child(2, 1), child(4, 2), child(5, 5)]
		const data = hierarchy([{ id: 1, tasks: cards }])
		expect(data.display).toEqual(
			new Map([
				[1, 3],
				[2, 1],
				[4, 2],
			]),
		)
		const focus = focusScope(data, 2)
		expect(focus.family).toEqual(new Set([1, 2, 3, 4]))
		expect(focus.display.has(2)).toBe(false)
		expect(focus.display.get(3)).toBe(2)
		expect(cards[0].related_tasks?.parenttask?.map((t) => t.id)).toEqual([2, 1])
		expect(hierarchy([{ id: 2, tasks: [...cards].reverse() }]).display).toEqual(data.display)
	})
	it('does not recurse through a 10,000-level import', () => {
		const cards = Array.from({ length: 10_000 }, (_, i) => child(i + 1, i || 1))
		const data = hierarchy([{ id: 1, tasks: cards }])
		const tree = groupRows(cards, data, data.display, new Set(), 1)
		expect(tree.rows.length).toBe(10_000)
		expect(tree.rows[0].local?.total).toBe(10_000)
		expect(tree.rows.at(-1)?.depth).toBe(9999)
		expect(focusScope(data, 1).family?.size).toBe(10_000)
		expect(trail(data, 10000).split(' › ')).toHaveLength(9)
	})
})

describe('move and filter semantics', () => {
	it('rejects no-ops and ambiguous positions on incomplete pages', () => {
		const tasks = [child(100), child(250), child(300)]
		expect(dropAnchor(tasks, 0, 250, false)).toBe(100)
		expect(dropAnchor(tasks, 1, 250, false)).toBeNull()
		expect(dropAnchor(tasks, 2, 250, false)).toBeNull()
		expect(dropAnchor(tasks, 3, 250, false)).toBe(0)
		expect(dropAnchor(tasks, 3, 250, true)).toBeUndefined()
		expect(dropAnchor(tasks, -1, 100, false)).toBeNull()
		expect(dropAnchor([], 0, 250, false)).toBe(0)
	})
	it('guards missing permissions, archived projects, filter columns, capacity and routine completion', () => {
		const props: BoardProps = {
			project: { id: 3, max_permission: 1 },
			buckets: [],
			view: { bucket_configuration_mode: 'manual', done_bucket_id: 2 },
			lang: 'en',
			userId: 3,
			selection: null,
			onselect: vi.fn(),
			oncreate: vi.fn(),
			onupdate: vi.fn(),
			onmove: vi.fn(),
		}
		const task = child(100)
		const full = { id: 1, count: 2, limit: 2 }
		expect(blockedMove(props, task, 1, full)).toBeNull()
		expect(blockedMove(props, task, 2, full)).toBe('full')
		expect(blockedMove(props, { ...task, routine: { enabled: true } }, 1, { id: 2 })).toBe('noRoutine')
		expect(blockedMove({ ...props, project: { id: 3 } }, task, 2, full)).toBe('forbidden')
		expect(blockedMove({ ...props, project: { ...props.project, is_archived: true } }, task, 2, full)).toBe(
			'forbidden',
		)
		expect(blockedMove({ ...props, view: { bucket_configuration_mode: 'filter' } }, task, 2, full)).toBe(
			'forbidden',
		)
		expect(blockedMove(props, { ...task, project_id: 8 }, 2, full)).toBe('forbidden')
	})
	it('filters only visible metadata, sorts without touching the original list, treats zero dates as absent', () => {
		const cards = [
			{ ...child(1), due_date: '0001-01-01T00:00:00Z' },
			{ ...child(2), due_date: '2021-06-01T00:00:00Z', assignees: [{ id: 3, name: 'Hana' }] },
			{ ...child(3), due_date: '2022-01-02T00:00:00Z', routine: { enabled: true, completed_period: true } },
		]
		expect(completed(cards[2])).toBe(true)
		expect(dueTime(cards[0])).toBe(Infinity)
		const now = Date.parse('2023-01-01T00:00Z')
		expect(filterCards(cards, { ...defaults(), status: 'overdue' }, 3, now, 'en')).toEqual([cards[1]])
		expect(filterCards(cards, { ...defaults(), query: 'HANA', mine: true }, 3, now, 'en')).toEqual([cards[1]])
		expect(filterCards(cards, { ...defaults(), sort: 'due' }, 3, now, 'en').map((c) => c.id)).toEqual([
			2, 3, 1,
		])
		expect(cards.map((c) => c.id)).toEqual([1, 2, 3])
	})
})

describe('account view preferences', () => {
	it('uses the cloud before owned browser storage and preserves other fields on width changes', () => {
		const controller = new AbortController()
		const account = { user: { id: 8 }, signal: controller.signal } as Session
		const other = { user: { id: 12 }, signal: new AbortController().signal } as Session
		const key = storageKey({ userId: 8 })
		const display = boardPreferences(account, key, '7:3')
		const update = vi.fn()
		const stop = display.watch(update)
		saveCloud(account, 'board.display', { '7:3': { mode: 'groups', layout: 'ledger', showParents: false } })
		expect(display.load()).toMatchObject({ mode: 'groups', layout: 'ledger', showParents: false })
		display.save({ width: 402 })
		expect(update).toHaveBeenLastCalledWith(expect.objectContaining({ width: 402, showParents: false }))
		expect(cloudValue(account, 'board.display')).toMatchObject({ '7:3': { width: 402, showParents: false } })
		expect(boardPreferences(account, key, '7:4').load().width).toBe(316)
		expect(boardPreferences(other, storageKey({ userId: 12 }), '7:3').load().width).toBe(316)
		expect(boardPreferences(account, key + ':schedule', '7:0', true).load().shortcuts).toBe(false)
		controller.abort()
		expect(display.save({ width: 399 }).width).toBe(316)
		stop()
	})
})

describe('local view preferences', () => {
	afterEach(() => {
		vi.unstubAllGlobals()
		clearBoardPreferences()
	})
	it('reads the v2 scope, ignores malformed fields and retains only bounded presentation data', () => {
		const storage = new Map<string, string>()
		vi.stubGlobal('localStorage', {
			getItem: (key: string) => storage.get(key),
			setItem: (key: string, value: string) => storage.set(key, value),
		})
		const key = storageKey({ userId: 1 })
		expect(key).toBe('kanban-display:v1:["/api/v2",1,1]')
		storage.set(
			key,
			JSON.stringify({
				views: { '3:1': { mode: 'groups', collapsed: ['1:2', null, [], 'invalid'], used: 1 } },
			}),
		)
		const view = preferences(key, '3:1')
		expect(view.load()).toMatchObject({ mode: 'groups', showParents: true, collapsed: ['1:2'] })
		view.save({ showParents: false, collapsed: Array.from({ length: 800 }, (_, i) => '1:' + i) })
		expect(view.load().collapsed.length).toBe(400)
		const other = preferences(storageKey({ userId: 2 }), '3:1')
		expect(other.load()).toMatchObject({ mode: 'cards', showParents: true, collapsed: [] })
		for (let i = 2; i < 44; i++) preferences(key, '3:' + i).save({ density: 'compact' })
		expect(Object.keys(JSON.parse(storage.get(key)!).views)).toHaveLength(40)
		expect(view.load().showParents).toBe(true)
	})
	it('isolates collapsed columns by server, account, identity type and view, including duplicate titles', () => {
		const storage = new Map<string, string>([['collapsedBuckets', '{"7":{"32":true}}']])
		vi.stubGlobal('localStorage', {
			getItem: (key: string) => storage.get(key),
			setItem: (key: string, value: string) => storage.set(key, value),
		})
		const self = storageKey({ userId: 1 })
		const column = preferences(self, '7:3')
		expect(column.load().collapsedLanes).toEqual([])
		column.save({
			collapsedLanes: [55, 0, 55, -1, 1.2, Infinity, Number.MAX_SAFE_INTEGER + 1, 19],
			collapsed: ['9:3'],
		})
		expect(column.load()).toMatchObject({ collapsedLanes: [55, 19], collapsed: ['9:3'] })
		for (const who of [
			{ userId: 2 },
			{ userId: 1, identityType: 2 },
			{ userId: 1, apiBaseUrl: '/sibling' },
		]) {
			expect(preferences(storageKey(who), '7:3').load().collapsedLanes).toEqual([])
		}
		expect(preferences(self, '7:30').load().collapsedLanes).toEqual([])
		expect(preferences(self, '-7:3').load().collapsedLanes).toEqual([])
		expect(storage.get('collapsedBuckets')).toEqual('{"7":{"32":true}}')
		column.save({ collapsedLanes: Array.from({ length: 500 }, (_, i) => i + 1) })
		expect(column.load().collapsedLanes).toHaveLength(400)
	})
	it('keeps an ephemeral fallback when browser storage is unavailable and releases it on logout', () => {
		vi.stubGlobal('localStorage', null)
		const view = preferences(storageKey({ userId: 8 }), '1:2')
		view.save({ showParents: false })
		expect(view.load().showParents).toBe(false)
		clearBoardPreferences()
		expect(view.load().showParents).toBe(true)
	})
})

describe('batch input', () => {
	it('trims line endings and whitespace without sorting or discarding repeated titles', () => {
		expect(quickTitles('  1 \r\n\n第二项\r 1  \r')).toEqual(['1', '第二项', '1'])
		expect(quickTitles(' \n \t ')).toEqual([])
	})
	it('uses the entire column count rather than the loaded page', () => {
		expect(remainingSlots({ id: 1, limit: 10, count: 9, tasks: [] })).toBe(1)
		expect(remainingSlots({ id: 1, limit: 10, count: 12 })).toBe(0)
		expect(remainingSlots({ id: 1, limit: 0, count: 12 })).toBe(Infinity)
	})
})

describe('column roles', () => {
	it('requires a normal, active administrator view with manual buckets', () => {
		const props = {
			project: { id: 3, max_permission: 2 },
			view: { id: 2, view_kind: 'kanban', bucket_configuration_mode: 'manual' },
			session: {},
		} as BoardProps
		expect(mayChangeRole(props)).toBe(true)
		for (const patch of [{ max_permission: 0 }, { max_permission: 1 }, { id: -3 }, { is_archived: true }])
			expect(mayChangeRole({ ...props, project: { ...props.project, ...patch } })).toBe(false)
		expect(mayChangeRole({ ...props, privateMode: true })).toBe(false)
		expect(mayChangeRole({ ...props, session: { guest: 7 } as BoardProps['session'] })).toBe(false)
		expect(mayChangeRole({ ...props, view: { ...props.view, bucket_configuration_mode: 'filter' } })).toBe(
			false,
		)
	})
	it('uses the exact bucket ID for duplicate names and clears a role with zero', () => {
		const before = { id: 1, default_bucket_id: 20, done_bucket_id: 10 }
		expect(roleTarget(before, 'default_bucket_id', 20)).toBe(0)
		expect(roleTarget(before, 'done_bucket_id', 20)).toBe(20)
		expect(viewChanged({ ...before }, before)).toBe(false)
		expect(viewChanged({ ...before, done_bucket_id: 21 }, before)).toBe(true)
		expect(viewChanged({ ...before, updated: '2026-02-01' }, before)).toBe(true)
	})
})

describe('board instance identity', () => {
	const initial = {
		id: 3,
		view_kind: 'kanban',
		bucket_configuration_mode: 'manual',
		updated: '2026-03-01',
	} as const
	it('keeps unsaved manual board drafts through role and title changes', () => {
		expect(viewIdentity(7, initial)).toBe(
			viewIdentity(7, {
				...initial,
				updated: '2026-03-10',
				default_bucket_id: 7,
				done_bucket_id: 2,
				title: 'Updated',
			}),
		)
	})
	it('remounts for a different scope, view or task set', () => {
		expect(viewIdentity(7, initial)).not.toBe(viewIdentity(8, initial))
		expect(viewIdentity(7, initial)).not.toBe(viewIdentity(7, { ...initial, id: 5 }))
		expect(viewIdentity(7, initial)).not.toBe(
			viewIdentity(7, { ...initial, filter: { filter: 'done = false' } }),
		)
		expect(viewIdentity(7, initial)).not.toBe(
			viewIdentity(7, { ...initial, bucket_configuration_mode: 'filter' }),
		)
		expect(viewIdentity(7, { ...initial, view_kind: 'list' })).not.toBe(
			viewIdentity(7, { ...initial, view_kind: 'list', updated: '2026-03-09' }),
		)
	})
})
