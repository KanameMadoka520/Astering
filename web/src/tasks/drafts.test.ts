import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest'
import { taskDraft, localTaskDrafts, clearTaskDrafts, revokeTaskDrafts } from './drafts'
import { patchConflict } from '../core/patchFailure'
import { validTaskId, itemId } from './checklist'
const scope = (id = 7) => ({ signal: new AbortController().signal, user: { id }, guest: undefined })
const keys = new Map<string, string>()
const storageSize = () => [...keys].reduce((size, [key, value]) => size + key.length + value.length, 0)
let storageLimit: number
beforeEach(() => {
	keys.clear()
	storageLimit = Infinity
	vi.stubGlobal('localStorage', {
		getItem: (key: string) => keys.get(key) ?? null,
		setItem: (key: string, value: string) => {
			const previous = keys.get(key)
			const added = previous === undefined ? key.length + value.length : value.length - previous.length
			if (storageSize() + added > storageLimit) throw new DOMException('Storage full', 'QuotaExceededError')
			keys.set(key, value)
		},
		removeItem: (key: string) => keys.delete(key),
		key: (n: number) => [...keys.keys()][n],
		get length() {
			return keys.size
		},
	})
	vi.stubGlobal('location', { origin: 'https://synthetic.example.test' })
})
afterEach(() => vi.unstubAllGlobals())
describe('task drafts', () => {
	it('distinguishes description, comment, edited comment, account and API root', () => {
		keys.set('editorDraft-v2:%2Fapi%2Fv2:1:7:task-description-91', '')
		keys.set(
			'editorDraft-v2:https%3A%2F%2Fsynthetic.example.test%2Fapi%2Fv2:1:7:task-comment-91-edit-12',
			'edit',
		)
		keys.set('editorDraft-v2:%2Fapi%2Fv2:1:77:task-description-91', 'other')
		keys.set('editorDraft-v2:%2Fapi%2Fv2:2:7:task-description-91', 'private')
		expect(taskDraft(scope(), 91)?.text).toBe('')
		expect(taskDraft(scope(), 91, 0)?.text).toBeNull()
		expect(taskDraft(scope(), 91, 12)?.text).toBe('edit')
		expect(localTaskDrafts(7)).toBe(2)
		expect(clearTaskDrafts(7)).toBe(true)
		expect(localTaskDrafts(7)).toBe(0)
		expect(localTaskDrafts(77)).toBe(1)
		expect([...keys.values()]).toContain('private')
	})
	it('does not open guest or closed sessions, survives denied storage', () => {
		expect(taskDraft({ ...scope(), guest: 11 }, 9)).toBeUndefined()
		expect(taskDraft({ ...scope(), signal: AbortSignal.abort() }, 9)).toBeUndefined()
		vi.stubGlobal('localStorage', null)
		expect(taskDraft(scope(), 9)).toBeUndefined()
		expect(localTaskDrafts(7)).toEqual(0)
		expect(clearTaskDrafts(7)).toBe(false)
	})
	it('does not clear a draft another tab has updated', () => {
		const a = taskDraft(scope(), 10)!
		a.write('one')
		const b = taskDraft(scope(), 10)!
		expect(b.write('two')).toBe(true)
		expect(a.acknowledge('one')).toBe(false)
		expect(a.write('three')).toBe(false)
		expect(taskDraft(scope(), 10)?.text).toBe('two')
		expect(b.acknowledge('one')).toBe(false)
		expect(b.acknowledge('two')).toBe(true)
	})
	it('clears only a revoked task, including old absolute API scopes, and fences late writers', () => {
		const desc = taskDraft(scope(), 12)!
		const fresh = taskDraft(scope(), 12, 0)!
		desc.write('old body')
		taskDraft(scope(), 120)?.write('unrelated')
		taskDraft(scope(77), 12)?.write('other user')
		keys.set(
			'editorDraft-v2:https%3A%2F%2Fsynthetic.example.test%2Fapi%2Fv2:1:7:task-comment-12-edit-9',
			'old edit',
		)
		revokeTaskDrafts(7, 12)
		expect(taskDraft(scope(), 12, 9)?.text).toBeNull()
		expect(taskDraft(scope(), 12)?.text).toBeNull()
		expect(fresh.write('late draft')).toBe(false)
		const newDraft = taskDraft(scope(), 12)!
		newDraft.write('old body')
		expect(desc.acknowledge('old body')).toBe(false)
		expect(taskDraft(scope(), 120)?.text).toEqual('unrelated')
		expect(taskDraft(scope(77), 12)?.text).toEqual('other user')
		clearTaskDrafts(7)
		expect([...keys.keys()].some((name) => name.endsWith(':task:12'))).toBe(false)
		expect(newDraft.write('late')).toBe(false)
	})
	it('uses a revoked draft in either API scope to fence both scopes when storage is full', () => {
		const fresh = taskDraft(scope(), 12, 0)!
		const sibling = taskDraft(scope(), 120)!
		sibling.write('keep task')
		taskDraft(scope(77), 12)?.write('keep account')
		const oldKey = 'editorDraft-v2:https%3A%2F%2Fsynthetic.example.test%2Fapi%2Fv2:1:7:task-comment-12-edit-9'
		keys.set(oldKey, 'older draft '.repeat(30))
		storageLimit = storageSize()

		revokeTaskDrafts(7, 12)

		expect(keys.has(oldKey)).toBe(false)
		expect([...keys.keys()].filter((name) => name.endsWith(':task:12'))).toHaveLength(2)
		expect(fresh.write('late')).toBe(false)
		expect(sibling.write('still writable')).toBe(true)
		expect(taskDraft(scope(77), 12)?.text).toBe('keep account')
	})
	it('clears only that account and fences both API scopes when storage is full', () => {
		const fresh = taskDraft(scope(), 12, 0)!
		taskDraft(scope(), 12)?.write('old body '.repeat(30))
		taskDraft(scope(77), 12)?.write('keep account')
		revokeTaskDrafts(7, 97)
		storageLimit = storageSize()

		expect(clearTaskDrafts(7)).toBe(true)

		expect(localTaskDrafts(7)).toBe(0)
		expect([...keys.keys()].some((name) => name.endsWith(':task:97'))).toBe(false)
		expect(fresh.write('late')).toBe(false)
		expect(taskDraft(scope(77), 12)?.text).toBe('keep account')
	})
	it('keeps task fences and other accounts when the cleared drafts cannot fund an account fence', () => {
		revokeTaskDrafts(7, 97)
		taskDraft(scope(), 12)?.write('x')
		taskDraft(scope(77), 12)?.write('keep account')
		storageLimit = storageSize()

		expect(clearTaskDrafts(7)).toBe(false)

		expect(localTaskDrafts(7)).toBe(0)
		expect([...keys.keys()].filter((name) => name.endsWith(':task:97'))).toHaveLength(2)
		expect(taskDraft(scope(77), 12)?.text).toBe('keep account')
	})
	it('rejects late callbacks even after saving identical text again', () => {
		const a = taskDraft(scope(), 99)!
		a.write('one')
		clearTaskDrafts(7)
		const b = taskDraft(scope(), 99)!
		b.write('one')
		expect(a.acknowledge('one')).toBe(false)
		expect(a.write('new')).toBe(false)
		expect(b.text).toBe('one')
	})
})
describe('checked task-item and API identities', () => {
	it('accepts old nanoids with new collision-resistant row identifiers', () => {
		expect(validTaskId('v_neG-21')).toBe(true)
		expect(validTaskId('x'.repeat(65))).toBe(false)
		expect(validTaskId('task@')).toBe(false)
		const ids = Array.from({ length: 500 }, itemId)
		expect(new Set(ids).size).toBe(500)
		expect(ids.every(validTaskId)).toBe(true)
	})
	it.each(['comment', 'description', 'updated', 'default_bucket_id', 'done_bucket_id'])(
		'only treats matching .81 JSON Patch tests on %s and modern 409 as a conflict',
		(field) => {
			const data = {
				detail: 'Unable to apply patch',
				errors: [{ message: 'testing value /' + field + ' failed: test failed' }],
			}
			expect(patchConflict(422, data)).toBe(true)
			expect(patchConflict(409, undefined)).toBe(true)
			expect(patchConflict(422, { ...data, errors: [] })).toBe(false)
			expect(patchConflict(422, { ...data, errors: [{ message: 'invalid field' }] })).toBe(false)
			expect(patchConflict(422, { ...data, detail: 'bad format' })).toBe(false)
			expect(patchConflict(403, data)).toBe(false)
			expect(patchConflict(422, { ...data, errors: ['', null, {}] })).toBe(false)
		},
	)
})
