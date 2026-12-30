import { describe, expect, it } from 'vitest'
import { ChangeSet, Text } from '@codemirror/state'
import type { NoteDelta, NoteUpdates } from '@sdk/types.gen'
import { article, plain } from './model'
import { difference, prepare, merge, slices } from './writing'

const base = article({ id: 1, title: 'Field diary', content: '晨🌟记录\n汇报', revision: 1 })
const fields = plain(base)
const document = (text: string) => Text.of(text.split('\n'))
const change = (insert: string, from: number, to = from) => ({ insert, from, to })
const op = (insert: string, from: number, to = from) =>
	ChangeSet.of(change(insert, from, to), base.content.length)
const messages = (...ops: Partial<NoteDelta>[]): NoteUpdates => ({
	changes: ops.map((item, i) => ({ revision: 2 + i, changes: [], author_id: 3, ...item })),
	content_bytes: 20,
	excerpt: '',
	member_count: 2,
	reset: false,
	role: 'editor',
	revision: 1 + ops.length,
	segment_count: 0,
	shared: true,
	transcript_bytes: 0,
	updated: '2026-12-30T00:00:00Z',
	version: 2,
})

describe('simultaneous note edits', () => {
	it('commutes at separate positions, preserves selections and the server-first tie order', () => {
		const edits = [op('先', 0), op('📌', 3), op('\n夜', base.content.length)]
		for (const local of edits)
			for (const other of edits) {
				const draft = local.apply(document(base.content))
				const result = merge(
					base,
					{ ...fields, content: draft.toString() },
					local,
					messages({ changes: slices(other) }),
					1,
				)!
				expect(result.remote.apply(draft).toString()).toBe(result.fields.content)
				expect(result.local.apply(document(result.base.content)).toString()).toBe(result.fields.content)
				expect(result.fields.content.length).toBe(draft.length + other.newLength - other.length)
			}
		const first = merge(
			base,
			{ ...fields, content: '乙' + fields.content },
			op('乙', 0),
			messages({ changes: [change('甲', 0)] }),
			1,
		)!
		expect(first.fields.content).toBe('甲乙' + fields.content)
	})
	it('reconciles an unacknowledged commit and later edits without duplicating text', () => {
		const sent = prepare(base, { ...fields, content: '前' + fields.content }, op('前', 0), 'batch')
		const tail = ChangeSet.of(change('后', sent.fields.content.length), sent.fields.content.length)
		const result = merge(
			base,
			{ ...fields, content: sent.fields.content + '后' },
			tail,
			messages({ changes: sent.body.changes, author_id: 1, client_id: 'batch' }, { append: '｜语音' }),
			1,
			sent,
		)!
		expect(result.base.content).toBe(sent.fields.content + '｜语音')
		expect(result.fields.content).toBe(sent.fields.content + '｜语音后')
		expect(slices(result.local)).toEqual([change('后', result.base.content.length)])
	})
	it('requeues the whole uncommitted batch when another writer won the revision', () => {
		const sent = prepare(base, { ...fields, content: '前' + fields.content }, op('前', 0), 'batch')
		const tail = ChangeSet.of(change('后', sent.fields.content.length), sent.fields.content.length)
		const result = merge(
			base,
			{ ...fields, content: sent.fields.content + '后' },
			tail,
			messages({ changes: [change('已', 3)], title: 'New heading' }),
			1,
			sent,
		)!
		expect(result.fields.content).toBe('前晨🌟已记录\n汇报后')
		expect(result.fields.title).toBe('New heading')
	})
	it('retains unresolved replacements, interleaved removals, stale snapshots and title conflicts for comparison', () => {
		const local = op('天', 0, 3)
		const draft = { ...fields, content: '天记录\n汇报' }
		expect(merge(base, draft, local, messages({ changes: [change('空', 1, 3)] }), 1)).toBeUndefined()
		expect(merge(base, draft, local, messages({ changes: [change('空', 1)] }), 1)).toBeUndefined()
		expect(merge(base, draft, local, { ...messages(), reset: true }, 1)).toBeUndefined()
		expect(merge(base, { ...draft, title: 'x' }, local, messages({ title: 'y' }), 1)).toBeUndefined()
	})
	it('preserves line endings and never splits a surrogate pair', () => {
		for (const old of ['🔥日记', '🌟🌟', '🤍\r\n记录', '']) {
			for (const value of ['🔥', '🪐🌟', '日记\r\n页', '']) {
				const changes = difference(old, value)
				expect(changes.apply(document(old)).toString()).toBe(value)
				for (const slice of slices(changes)) expect(() => encodeURIComponent(slice.insert)).not.toThrow()
			}
		}
	})
})
