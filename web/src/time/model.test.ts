import { describe, it, expect, vi } from 'vitest'
import { zoned } from '../views/schedule'
import {
	normalize,
	display,
	duration,
	draftFrom,
	pendingDraft,
	sameEntry,
	fill,
	defaults,
	expression,
	link,
	parse,
	range,
	prepare,
	type Draft,
} from './model'
import { canTrack } from './gate'
import { modules } from '../core/modules'
vi.stubGlobal('location', { origin: 'http://127.0.0.1' })
const sh = zoned('Asia/Shanghai')
const record = normalize({
	id: 111,
	user_id: 7,
	task_id: 1,
	start_time: '2026-03-10T01:00:00Z',
	end_time: '2026-03-10T03:12:34Z',
})!
const now = '2026-03-10T05:34:12Z'
const form: Draft = {
	project: 1,
	task: 0,
	description: '整理',
	start: '2026-03-10T08:30',
	end: '2026-03-10T11:10',
	live: false,
}

describe('Time tracking module', () => {
	it('requires the Astering module and a signed-in member', () => {
		const enabled = modules({ astering_modules: ['time_tracking'] })
		expect(canTrack(true, enabled)).toBe(false)
		expect(canTrack(false, modules(null))).toBe(false)
		expect(canTrack(false, modules({ astering_modules: ['administration'] }))).toBe(false)
		expect(canTrack(false, modules({ enabled_pro_features: ['time_tracking'] }))).toBe(false)
		expect(canTrack(false, enabled)).toBe(true)
	})
	it('fails closed immediately when revoked even for a stale open panel', async () => {
		const { entries, save, timer, stop } = await import('./service')
		const s = {
			check() {},
			cache: { getQueryData: () => ({ astering_modules: [], enabled_pro_features: ['time_tracking'] }) },
			user: { id: 7 },
		} as unknown as import('../core/session').Session
		const p = { signal: new AbortController().signal }
		await expect(entries(s, defaults()).queryFn(p)).rejects.toMatchObject({ status: 404 })
		await expect(timer(s).queryFn(p)).rejects.toMatchObject({ status: 404 })
		await expect(save(s, record)).rejects.toMatchObject({ status: 404 })
		await expect(stop(s, record)).rejects.toMatchObject({ status: 404 })
	})
})
describe('Tracking clock and filters', () => {
	it('preserves new edits without extending the end time of an earlier save', () => {
		const saved = draftFrom(record, sh)
		const sent = { ...saved, end: '' }
		expect(pendingDraft(sent, { ...sent }, saved)).toBeUndefined()
		const latest = { ...sent, description: 'later draft' }
		expect(pendingDraft(sent, latest, saved)).toEqual({ ...saved, description: latest.description })
		const moved = { ...latest, task: 0, project: 4, end: '2026-03-10T12:05' }
		expect(pendingDraft(sent, moved, saved)).toEqual(moved)
	})
	it('filters only by validated IDs and strict dates', () => {
		const f = parse(new URLSearchParams('task=5&project=3&user=me&from=now-7d&to=now&page=2'))!
		expect(expression(f, 17)).toBe(
			'start_time >= now-7d && start_time < now && user_id = 17 && task_id = 5 && project_id = 3',
		)
		expect(expression(f)).toBeUndefined()
		expect(parse(new URL(link(f), 'http://localhost').searchParams)).toEqual(f)
		for (const input of [
			'from=2026-03-12&to=2026-03-10',
			'from=now%26%26x',
			'project=x',
			'page=0',
			'task=-1',
			'to=2026-02-29',
		])
			expect(parse(new URLSearchParams(input))).toBeUndefined()
	})
	it('preserves explicit all dates and leap days', () => {
		const f = { ...defaults(), ...range(0, '2026-03-10') }
		expect(parse(new URL(link(f), 'http://localhost').searchParams)).toEqual(f)
		expect(expression(f)).toEqual('')
		expect(range(7, '2024-03-01')).toEqual({ from: '2024-02-24', to: '2024-03-02' })
	})
	it('validates exclusive task vs project and discards malformed rows', () => {
		expect(normalize({ ...record, project_id: 3 })).toBeUndefined()
		expect(normalize({ ...record, end_time: 'bad' })).toBeUndefined()
		expect(normalize({ ...record, user_id: 0 })).toBeUndefined()
		expect(normalize({ ...record, end_time: '2025-02-01' })).toBeUndefined()
		expect(sameEntry(record, { ...record, comment: 'new' })).toBe(false)
		expect(sameEntry(record, record)).toBe(true)
	})
	it('renders durations over 24h and ignores time skew', () => {
		expect(display(duration(record, 0))).toBe('02:12:34')
		expect(display(25 * 3600 + 5)).toBe('25:00:05')
		expect(duration({ ...record, end_time: null }, 0)).toBe(0)
	})
	it('applies the user clock and only the active user’s recent records', () => {
		const foreign = { ...record, user_id: 8, end_time: now }
		expect(fill([foreign, record], 7, sh, '08:35', now).start).toBe('2026-03-10T11:12:34')
		expect(fill([foreign], 7, sh, '08:35', now).start).toBe('2026-03-10T08:35:00')
		expect(fill([], 7, sh, '16:00', now).start).toBe('2026-03-10T13:34:12')
	})
	it('rejects conflicting owners and avoids reopening completed entries', () => {
		expect(prepare({ ...form, task: 2 }, sh, now)).toBeUndefined()
		expect(prepare({ ...form, project: 0 }, sh, now)).toBeUndefined()
		expect(prepare({ ...form, live: true }, sh, now, record)).toBeUndefined()
		expect(prepare({ ...form, live: true }, sh, now)?.end_time).toBeNull()
		expect(prepare({ ...form, end: '' }, sh, now)?.end_time).toBe(now)
	})
	it('preserves seconds, validates time gaps and allows retaining a repeated hour', () => {
		const ny = zoned('America/New_York')
		const previous = { ...record, start_time: '2026-11-01T05:30:00Z', end_time: '2026-11-01T07:30:00Z' }
		const fall = { ...form, start: '2026-11-01T01:30:00', end: '2026-11-01T02:30:00' }
		expect(prepare(fall, ny, now)).toBeUndefined()
		expect(prepare(fall, ny, now, previous)?.start_time).toBe(previous.start_time)
		expect(prepare({ ...form, start: '2026-03-08T02:30' }, ny, now)).toBeUndefined()
	})
})
