import { describe, it, expect } from 'vitest'
import type {
	StorageFileItem,
	StorageConversationItem,
	StoragePreview,
	StoragePreviewItem,
	StorageExecuteItem,
} from '@sdk/types.gen'
import {
	reason,
	initial,
	inventory,
	isolate,
	eligible,
	bytes,
	review,
	receipt,
	link,
	selections,
} from './model'
const file: StorageFileItem = {
	kind: 'file',
	id: '8',
	file_id: 8,
	can_purge: false,
	can_trash: true,
	in_drive: true,
	created: '',
	size: 10,
	mime: 'text/plain',
	name: 'sample',
	pinned: false,
	preview_bytes: 7,
	revision: '2',
	storage_complete: true,
	trash: false,
	url: 'https://synthetic.example.test',
	usage_count: -1,
	usages_complete: false,
}
const chat: StorageConversationItem = {
	kind: 'conversation',
	archived: false,
	attachment_count: 1,
	bytes: 3072,
	compacting: false,
	id: 'abc-def',
	pinned: false,
	revision: 'rev',
	running: false,
	shared_attachments: true,
	title: 'sample',
	updated: '',
	url: 'https://synthetic.example.test',
}
const choice = selections([file], 'trash')
const row: StoragePreviewItem = {
	...choice[0]!,
	bytes: 10,
	expected_freed_bytes: 0,
	allowed: true,
	name: 'sample',
	reason: '',
	token: 'synthetic',
	usages: [],
}
const result: StorageExecuteItem = {
	id: row.id,
	kind: row.kind,
	action: 'trash',
	status: 'completed',
	reason: '',
	bytes_complete: true,
	freed_bytes: 0,
}
const preview: StoragePreview = { expires_at: '2034-01-29T11:00:00Z', items: [row], expected_freed_bytes: 0 }
describe('Personal storage', () => {
	it('maps summaries to matching scope and independent sorting', () => {
		expect(inventory(isolate('trash')!)).toMatchObject({ tab: 'files', query: { scope: 'trash' } })
		expect(inventory(isolate('images')!)).toMatchObject({ query: { scope: 'active', category: 'images' } })
		expect(inventory(isolate('previews')!)).toMatchObject({
			query: { category: 'previews', sort_by: 'preview_bytes' },
		})
		expect(
			inventory({ ...initial, tab: 'chats', chatOrder: 'updated', search: '  word  ', running: 'running' }),
		).toMatchObject({ tab: 'chats', query: { sort_by: 'updated', q: 'word', running: 'running' } })
		expect(isolate('settings')).toBeUndefined()
	})
	it('keeps only explicit internal deep links', () => {
		expect(link(file)).toEqual('/drive?file=8')
		expect(link({ ...file, trash: true })).toEqual('/drive?file=8&show=trash')
		expect(link({ ...file, in_drive: false })).toBeUndefined()
		expect(link(chat)).toEqual('/ai?chat=abc-def')
		expect(link({ ...chat, id: '../../abc' })).toBeUndefined()
	})
	it('distinguishes preview bytes from originals and protected files', () => {
		const managed = { ...file, in_drive: false, revision: '0' }
		expect(bytes(file, 'trash')).toBe(10)
		expect(bytes(file, 'clear_previews')).toBe(7)
		expect(eligible(managed, 'clear_previews')).toBe(true)
		expect(eligible(managed, 'trash')).toBe(false)
		expect(eligible(file, 'purge')).toBe(false)
		expect(eligible({ ...file, trash: true, can_purge: true }, 'purge')).toBe(true)
		expect(eligible({ ...file, trash: true }, 'trash')).toBe(false)
		expect(eligible({ ...file, preview_bytes: 0 }, 'clear_previews')).toBe(false)
	})
	it('blocks active and compacting conversations', () => {
		expect(eligible(chat, 'delete')).toBe(true)
		expect(eligible({ ...chat, running: true }, 'delete')).toBe(false)
		expect(eligible({ ...chat, compacting: true }, 'delete')).toBe(false)
		expect(eligible(chat, 'trash')).toBe(false)
		expect(eligible(file, 'delete')).toBe(false)
	})
	it('checks cardinality and preserves exact revisions', () => {
		expect(choice).toEqual([{ kind: 'file', id: '8', revision: '2', action: 'trash' }])
		expect(() => selections([], 'trash')).toThrow()
		expect(() => selections([file, file], 'trash')).toThrow()
		const batch = Array.from({ length: 51 }, (_, i) => ({ ...file, id: String(i + 1) }))
		expect(() => selections(batch, 'trash')).toThrow()
		expect(selections(batch.slice(0, 50), 'trash')).toHaveLength(50)
	})
	it('accepts eligible and blocked reviews with no implied deletion', () => {
		expect(review(choice, preview).total).toBe(0)
		const blocked = { ...row, reason: 'in_use', token: '', allowed: false }
		expect(review(choice, { ...preview, items: [blocked] }).rows[0].allowed).toBe(false)
	})
	it('rejects invalid previews before submitting confirmation', () => {
		for (const bad of [
			{ revision: '3' },
			{ id: '12' },
			{ kind: 'conversation' as const },
			{ action: 'purge' as const },
			{ expected_freed_bytes: 10 },
			{ token: '' },
			{ usages: [{ restricted: true }] },
		])
			expect(() => review(choice, { ...preview, items: [{ ...row, ...bad }] })).toThrow()
		expect(() => review(choice, { ...preview, expires_at: 'invalid' })).toThrow()
		expect(() => review(choice, { ...preview, items: null })).toThrow()
		expect(() => review(choice, { ...preview, expected_freed_bytes: 42 })).toThrow()
	})
	it('matches each receipt once and never overstates replayed bytes', () => {
		expect(receipt(row, [result])).toMatchObject({ freed_bytes: 0, name: 'sample', status: 'completed' })
		for (const bad of [
			{ action: 'purge' },
			{ id: '3' },
			{ kind: 'conversation' },
			{ freed_bytes: -1 },
			{ status: 'already_done' as const, freed_bytes: 77 },
		])
			expect(() => receipt(row, [{ ...result, ...bad }])).toThrow()
		expect(() => receipt(row, [result, result])).toThrow()
		expect(() => receipt(row, null)).toThrow()
	})
})

it('explains why the last preview stays when the original cannot be verified', () => {
	expect(reason('original_unverified', true)).toContain('已保留预览')
	expect(reason('original_unverified', false)).toContain('Previews were kept')
})
