import { describe, it, expect } from 'vitest'
import type { Session } from '../core/session'
import { stageDraft, takeDraft } from './handoff'
import {
	article,
	bytes,
	validate,
	sections,
	receiptUpdate,
	stamp,
	segment,
	manual,
	elapsed,
	quote,
	normalizeReceipt,
	followed,
	type Page,
	searchBody,
	type Lookup,
	target,
} from './model'
import { normalize } from './preferences'
import { noteScope } from './link'

const one = (n: number) =>
	segment(
		{
			id: n,
			note_id: 5,
			client_id: 'key-' + n,
			text: '第' + n + '句',
			start_ms: n * 5000,
			end_ms: n * 5000 + 2110,
			timing_estimated: n === 1,
		},
		5,
	)
describe('Private note document', () => {
	it('must match the requested ID and a server revision', () => {
		const text = { id: 5, revision: 7, title: '资料' }
		expect(article(text, 5)).toMatchObject({ title: '资料', content: '', pinned: false })
		expect(() => article(text, 7)).toThrow()
		expect(() => article({ ...text, revision: 0 })).toThrow()
	})
	it('counts titles by Unicode scalar, text by UTF-8 bytes', () => {
		const base = { title: '💡'.repeat(250), content: '整理', pinned: false }
		expect(validate(base)).toBeUndefined()
		expect(validate({ ...base, title: base.title + '!' })).toBe('title')
		expect(bytes('整理')).toBe(6)
		expect(validate({ ...base, content: '文'.repeat(3 * 1024 * 1024) })).toBe('content')
	})
	it('requests a bounded civil time span and does not send arbitrary search wildcards', () => {
		const query: Lookup = {
			first: '2028-02-01',
			last: '2028-02-29',
			part: '',
			time_field: 'recorded',
			phrase: '遥感',
		}
		expect(searchBody(query, '', false)).toMatchObject({
			date_from: '2028-02-01',
			date_until: '2028-03-01',
			transcript_contains: '遥感',
		})
		expect(searchBody({ ...query, last: '2028-03-03' }, '', false)).toBeUndefined()
		expect(searchBody({ ...query, phrase: '%' }, '', false)).toBeUndefined()
		expect(searchBody({ ...query, part: 'afternoon' }, '', false)).toBeUndefined()
		expect(target(5, 2, 155)).toBe('/notes/5?page=2&segment=155&section=transcript')
		expect(target(5, 2, 155, undefined, 'incoming')).toBe(
			'/notes/5?scope=incoming&page=2&segment=155&section=transcript',
		)
		expect(target(0, 1, undefined, undefined, 'shared')).toBe('/notes?scope=shared')
		expect(noteScope('other-account')).toBe('all')
	})
	it('keeps preferences conservative and account-scoped', () => {
		expect(normalize(null, 'GMT')).toMatchObject({
			live_notes_allow_background: false,
			live_notes_keep_awake: false,
			live_notes_auto_append: false,
			live_notes_timezone: 'GMT',
		})
		expect(normalize({ live_notes_auto_append: 'true', live_notes_engine: 'local' })).toMatchObject({
			live_notes_auto_append: false,
			live_notes_engine: 'local',
		})
	})
})
describe('Final transcript segments', () => {
	it('retains the segment author on both paged transcripts and recording receipts', () => {
		const author = { id: 8, username: 'editor', name: '编辑者' }
		const row = { ...one(2), author }
		expect(segment(row, 5).author).toEqual(author)
		expect(segment({ ...row, author: { ...author, id: 0 } }, 5).author).toBeUndefined()
		expect(segment(one(1), 5).author).toBeUndefined()
		const receipt = normalizeReceipt({ segment: row, stats: { segment_count: 2, transcript_bytes: 12 } }, 5)
		expect(receipt.segment.author).toEqual(author)
	})
	it('never guesses capture time or accepts another note ID', () => {
		expect(manual('原文', 0, 300, '', 'UTC', false)).toMatchObject({
			captured_at: undefined,
			timing_estimated: true,
		})
		expect(manual('原文', 0, 300, '2026-03-08T02:30', 'America/New_York', false)).toBeUndefined()
		expect(manual('原文', 30, 20, '', 'UTC', false)).toBeUndefined()
		expect(manual('文'.repeat(23000), 0, 100, '', 'UTC', false)).toBeUndefined()
		expect(() => segment(one(1), 3)).toThrow()
	})
	it('quotes selected rows in source order only and labels estimates', () => {
		expect(quote([one(1), one(2), one(3)], [3, 4, 1], 'UTC', 'zh-CN')).toBe(
			'[≈ 00:05–00:07] 第1句\n\n[00:15–00:17] 第3句',
		)
		expect(elapsed(27 * 3600000 + 63000)).toBe('27:01:03')
	})
	it('deduplicates replayed receipts, detects gaps and keeps at most 100 results', () => {
		const initial: Page = {
			items: Array.from({ length: 100 }, (_, i) => one(i + 1)),
			hasMore: false,
			total: 100,
			next: 100,
			incomplete: false,
		}
		const receipt = (n: number) =>
			normalizeReceipt({ segment: one(n), stats: { segment_count: n, transcript_bytes: n * 6 } }, 5)
		expect(followed(initial, receipt(99))).toBe(initial)
		expect(followed(initial, receipt(102))).toMatchObject({ incomplete: true, total: 100 })
		const next = followed(initial, receipt(101))
		expect(next.items.length).toBe(100)
		expect(next.items[0].id).toBe(2)
		expect(next.next).toBe(101)
	})
	it('never invents a time range when a manual excerpt lacks offsets', () => {
		const empty = { ...one(1), start_ms: 0, end_ms: 0 }
		expect(stamp(empty)).toBe('')
		expect(quote([empty], [1], 'UTC', 'zh-CN')).toBe('第1句')
	})
	it('shows distinct endpoints when a segment starts and ends in the same second', () => {
		const brief = { ...one(1), start_ms: 4100, end_ms: 4610, timing_estimated: true }
		expect(stamp(brief)).toBe('≈ 00:04.100–00:04.610')
		expect(stamp({ ...brief, end_ms: 5100 })).toBe('≈ 00:04–00:05')
	})
	it('previews long text without dropping Unicode or looping on a single paragraph', () => {
		const text = 'a'.repeat(63999) + '🌠' + '夏天'.repeat(30000) + '\n\n' + 'abcd'.repeat(52000)
		const slices = sections(text)
		const parts = slices.map((at, i) => text.slice(at, slices[i + 1]))
		expect(parts.join('')).toEqual(text)
		expect(parts.every((v) => v.length <= 64001 && v.length > 0 && !/^[\uDC00-\uDFFF]/.test(v))).toBe(true)
	})
	it('can update transcript metadata safely without replacing draft text or its revision', () => {
		const current = article({
			id: 5,
			revision: 7,
			title: '远行',
			content: '夏天',
			segment_count: 1,
			transcript_bytes: 6,
		})
		const receipt = normalizeReceipt(
			{ segment: one(2), stats: { segment_count: 2, transcript_bytes: 12, article_revision: 8 } },
			5,
		)
		const next = receiptUpdate(current, receipt)
		expect(next).toMatchObject({ segment_count: 2, transcript_bytes: 12, revision: 7, content: '夏天' })
		expect(receiptUpdate(next, receipt)).toBe(next)
	})
	it('hands only one in-memory draft to the current identity and clears on logout', () => {
		const controller = new AbortController()
		const a = { check() {}, signal: controller.signal } as Session
		const b = { ...a } as Session
		stageDraft(a, 'first')
		expect(takeDraft(b)).toBeUndefined()
		expect(takeDraft(a)).toBe('first')
		expect(takeDraft(a)).toBeUndefined()
		stageDraft(a, 'second')
		controller.abort()
		expect(takeDraft(a)).toBeUndefined()
	})
})
