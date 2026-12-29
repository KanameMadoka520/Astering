import { describe, it, expect } from 'vitest'
import { snapshotTitle } from './labels'
import {
	readURL,
	address,
	validName,
	validEntity,
	snapshot,
	review,
	eligible,
	receipt,
	fileRef,
} from './model'
import { formatValue, fieldName, knownField } from './labels'
const path = { project: 4, version: 17 }
const p = { id: 4, max_permission: 2 }
const version = snapshot(
	{ name: 'Baseline', project_id: 4, id: 17, sequence: 1, content_hash: 'a'.repeat(64), kind: 'manual' },
	4,
	17,
)
const raw = {
	target_version_id: 17,
	project_id: 4,
	target_hash: 'a'.repeat(64),
	current_hash: 'b'.repeat(64),
	plan_hash: 'c'.repeat(64),
	summary: {},
	can_restore: true,
	preserved: { permissions: true, comments: 1, progress: 3, checkins: 4, time_entries: 2 },
	changes: { total: 1 },
}
const plan = review(raw, path)
const url = 'https://example.test'
describe('Version history', () => {
	it('serializes selected content independently of the timeline page', () => {
		const params = { page: 2, version: 17, content: true, kind: 'attachment' as const, sheet: 4 }
		expect(readURL(new URL(address(4, params), url))).toEqual(params)
		expect(readURL(new URL('/?page=2&version=0&sheet=3', url))).toMatchObject({
			page: 2,
			version: 0,
			sheet: 1,
		})
		expect(readURL(new URL('/?page=99a&version=2&section=content&kind=random&sheet=4.2', url))).toMatchObject(
			{ page: 1, kind: '', sheet: 1 },
		)
	})
	it('validates checkpoint names and compound row keys', () => {
		expect(validName('🙂'.repeat(160))).toBe(true)
		expect(validName('字'.repeat(161))).toBe(false)
		expect(validName(' ')).toBe(false)
		expect(validEntity('relation', '1:2:subtask')).toBe(true)
		for (const key of ['', '..', '/', 'foo?bar', 'a\\b']) expect(validEntity('task', key)).toBe(false)
	})
	it('rejects mismatched snapshot identity, incomplete facts and wrong plan scope', () => {
		expect(() => snapshot(version, 2)).toThrow()
		expect(() => snapshot({ ...version, content_hash: '' }, 4)).toThrow()
		expect(() => review(raw, { ...path, version: 7 })).toThrow()
		expect(() => review({ ...raw, preserved: { ...raw.preserved, comments: -1 } }, path)).toThrow()
		expect(() => review({ ...raw, plan_hash: '' }, path)).toThrow()
		expect(() => review({ ...raw, changes: { total: 1, items: [{ kind: 'invalid' }] } }, path)).toThrow()
	})
	it('permits a nonempty verified admin restore only', () => {
		expect(eligible(p, version, plan)).toBe(true)
		for (const bad of [
			{ ...p, max_permission: 1 },
			{ ...p, max_permission: 0 },
			{ ...p, id: 8 },
			{ ...p, is_archived: true },
		])
			expect(eligible(bad, version, plan)).toBe(false)
		for (const bad of [
			{ ...plan, target_hash: 'other' },
			{ ...plan, can_restore: false },
			{ ...plan, changes: { total: 0 } },
			{ ...plan, conflicts: [{ code: 'unavailable' }] },
		])
			expect(eligible(p, version, bad)).toBe(false)
	})
	it('requires verified metadata for both restore snapshots', () => {
		const result = {
			verified: true,
			changed_task_ids: [2],
			removed_task_ids: [5],
			project_id: 4,
			restored_from_version_id: 17,
			before_version_id: 19,
			current_hash: 'a'.repeat(64),
			version: { ...version, id: 20, kind: 'restored' as const },
		}
		expect(receipt(result, path)).toMatchObject({ after: 20, before: 19 })
		for (const bad of [
			{ ...result, verified: false },
			{ ...result, before_version_id: 20 },
			{ ...result, current_hash: 'other' },
			{ ...result, project_id: 1 },
		])
			expect(() => receipt(bad, path)).toThrow()
	})
	it('limits saved image resolution to same-origin references for this version', () => {
		const ok = '/api/v2/projects/4/versions/17/files/52'
		expect(fileRef(ok, path, url)).toBe(52)
		expect(fileRef(url + ok, path, url)).toBe(52)
		for (const invalid of [
			'https://other.invalid' + ok,
			'//other.invalid' + ok,
			ok + '?query=1',
			ok.replace('/17/', '/7/'),
			ok.replace('/4/', '/8/'),
			ok.replace('52', '0'),
			ok + '#unsafe',
		])
			expect(fileRef(invalid, path, url)).toBeUndefined()
	})
	it('formats known fields safely without displaying internal fields', () => {
		expect(fieldName('other_id', 'assignee', true)).toBe('成员')
		expect(knownField('content_hash')).toBe(false)
		expect(knownField('__proto__')).toBe(false)
		expect(formatValue(0.55, 'percent_done', 'task', 'zh-CN', 'UTC')).toBe('55%')
		expect(formatValue({ password: 'sensitive' }, 'value', 'task', 'en', 'UTC')).not.toContain('sensitive')
	})
})

describe('snapshot title localization', () => {
	it('only translates the generated prefix, even when the source has a similar name', () => {
		const source = 'Restored · #6 · 第一个版本'
		const restored = {
			name: 'Restored · #7 · ' + source,
			kind: 'restored' as const,
			restored_from_version_id: 300,
		}
		expect(snapshotTitle(restored, true)).toBe('已恢复 · #7 · ' + source)
		expect(snapshotTitle(restored, false)).toBe('Restored · #7 · ' + source)
		expect(
			snapshotTitle({ ...restored, kind: 'before_restore', name: 'Before restore · #7 · ' + source }, true),
		).toBe('恢复前 · #7 · ' + source)
		expect(snapshotTitle({ ...restored, kind: 'manual' }, true)).toBe(restored.name)
		expect(snapshotTitle({ ...restored, kind: 'daily' }, true)).toBe(restored.name)
		expect(snapshotTitle({ ...restored, restored_from_version_id: 0 }, true)).toBe(restored.name)
		expect(snapshotTitle({ ...restored, name: 'Restored by hand' }, true)).toBe('Restored by hand')
	})
})
