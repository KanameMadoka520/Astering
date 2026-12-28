import type {
	AsterNote,
	AsterNoteSegment,
	AsterNoteSegmentWritable,
	AsterNoteImportReceipt,
	AsterNoteLookupBodyWritable,
} from '@sdk/types.gen'
import type { Lang } from '../board/types'
import type { Session } from '../core/session'
import type { Navigation } from '../core/navigation.svelte'
import { dateShift, isDay, tick, zoned } from '../views/schedule'
export interface Context {
	session: Session
	lang: Lang
	nav: Navigation
}
export const isId = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n > 0
const nonnegative = (n: unknown): n is number => n === 0 || isId(n)
export type Article = ReturnType<typeof article>
export function article(note: AsterNote, id?: number) {
	if (!isId(note.id) || (id && id !== note.id) || !isId(note.revision) || !note.title)
		throw new Error('Invalid note')
	return {
		...note,
		id: note.id,
		revision: note.revision,
		title: note.title,
		content: note.content ?? '',
		pinned: !!note.pinned,
		segment_count: note.segment_count ?? 0,
		transcript_bytes: note.transcript_bytes ?? 0,
	}
}
export type Text = Pick<Article, 'title' | 'content' | 'pinned'>
export const plain = (a: Text): Text => ({ title: a.title, content: a.content, pinned: a.pinned })
export const same = (a: Text, b: Text) =>
	a.pinned === b.pinned && a.content === b.content && a.title === b.title
export function validate(a: Text) {
	const title = a.title.trim()
	if (!title || title.length > 500 || [...title].length > 250 || /[\r\n\0]/.test(a.title)) return 'title'
	if (a.content.includes('\0') || bytes(a.content) > 8 * 1024 * 1024) return 'content'
}
const encoder = new TextEncoder()
export const bytes = (value: string) => encoder.encode(value).byteLength
export type Segment = ReturnType<typeof segment>
export function segment(row: AsterNoteSegment, note: number) {
	if (
		!isId(row.id) ||
		row.note_id !== note ||
		!nonnegative(row.start_ms) ||
		!nonnegative(row.end_ms) ||
		row.start_ms > row.end_ms ||
		!row.client_id ||
		!row.text
	)
		throw new Error('Invalid segment')
	return {
		...row,
		id: row.id,
		note_id: row.note_id,
		start_ms: row.start_ms,
		end_ms: row.end_ms,
		text: row.text,
		client_id: row.client_id,
	}
}
export function normalizeReceipt(value: AsterNoteImportReceipt, note: number) {
	const stats = value.stats
	if (!value.segment || !isId(stats?.segment_count) || !nonnegative(stats?.transcript_bytes))
		throw new Error('Invalid receipt')
	return {
		segment: segment(value.segment, note),
		stats: { ...stats, segment_count: stats.segment_count, transcript_bytes: stats.transcript_bytes },
	}
}
export type Receipt = ReturnType<typeof normalizeReceipt>
export interface Page {
	items: Segment[]
	hasMore: boolean
	total: number
	next: number
	incomplete: boolean
}
export function followed(page: Page, receipt: Receipt): Page {
	const { stats, segment } = receipt
	if (page.items.some((s) => s.id === segment.id) || page.total >= stats.segment_count) return page
	if (page.next >= segment.id || stats.segment_count !== page.total + 1) return { ...page, incomplete: true }
	return {
		items: [...page.items.slice(-99), segment],
		hasMore: page.total >= 100,
		total: page.total + 1,
		next: segment.id,
		incomplete: page.incomplete,
	}
}
// Transcript-only receipts are enough to advance the counters. Never synthesize
// the article text locally when its authoritative revision has changed.
export function receiptUpdate(note: Article, { stats }: Receipt) {
	if (stats.segment_count <= note.segment_count || stats.transcript_bytes < note.transcript_bytes) return note
	return {
		...note,
		segment_count: stats.segment_count,
		transcript_bytes: stats.transcript_bytes,
		updated: stats.updated || note.updated,
	}
}
export function sections(value: string) {
	const starts = [0]
	const cap = 64_000
	let i = 0
	while (value.length - i > cap) {
		const window = value.slice(i + cap / 2, i + cap)
		const at = window.lastIndexOf('\n\n')
		let end = i + (at < 0 ? cap : cap / 2 + at + 2)
		if (/[\uD800-\uDBFF]/.test(value[end - 1])) end++
		if (end >= value.length) break
		starts.push(end)
		i = end
	}
	return starts
}
export function stamp(row: Segment) {
	if (!row.start_ms && !row.end_ms) return ''
	const precise =
		row.end_ms > row.start_ms && Math.floor(row.start_ms / 1000) === Math.floor(row.end_ms / 1000)
	const point = (ms: number) => elapsed(ms) + (precise ? '.' + String(ms % 1000).padStart(3, '0') : '')
	return (
		(row.timing_estimated ? '≈ ' : '') +
		point(row.start_ms) +
		(row.end_ms > row.start_ms ? '–' + point(row.end_ms) : '')
	)
}
export function elapsed(ms: number) {
	const seconds = Math.max(0, Math.floor(ms / 1000))
	const hour = Math.floor(seconds / 3600)
	return (
		(hour ? hour + ':' : '') +
		String(Math.floor(seconds / 60) % 60).padStart(2, '0') +
		':' +
		String(seconds % 60).padStart(2, '0')
	)
}
const dateFormats = new Map<string, Intl.DateTimeFormat>()
export function dateTime(when: string | undefined, zone: string, lang: Lang, full = false) {
	if (!when || !Number.isFinite(Date.parse(when)) || when.startsWith('0001-')) return ''
	const key = zone + '|' + lang + '|' + full
	if (!dateFormats.has(key)) {
		const fmt = new Intl.DateTimeFormat(lang, {
			timeZone: zone,
			year: full ? 'numeric' : undefined,
			month: 'short',
			day: 'numeric',
			hour: '2-digit',
			minute: '2-digit',
			second: full ? '2-digit' : undefined,
			hourCycle: 'h23',
			timeZoneName: full ? 'shortOffset' : undefined,
		})
		if (dateFormats.size >= 20) dateFormats.clear()
		dateFormats.set(key, fmt)
	}
	return dateFormats.get(key)!.format(Date.parse(when))
}
export function quote(rows: Segment[], selected: number[], zone: string, lang: Lang) {
	const ids = new Set(selected)
	return rows
		.filter((r) => ids.has(r.id))
		.map((r) => {
			const point = [dateTime(r.captured_at, zone, lang, true), stamp(r)].filter(Boolean).join(' · ')
			return (point ? '[' + point + '] ' : '') + r.text
		})
		.join('\n\n')
}
export type Lookup = Required<Pick<AsterNoteLookupBodyWritable, 'time_field'>> & {
	first: string
	last: string
	part: NonNullable<AsterNoteLookupBodyWritable['day_part']> | ''
	phrase: string
}
export function searchBody(o: Lookup, q: string, pinned: boolean): AsterNoteLookupBodyWritable | undefined {
	if (
		!isDay(o.first) ||
		!isDay(o.last) ||
		o.last >= '9998-12-31' ||
		o.last < o.first ||
		tick(o.last) - tick(o.first) >= 31 ||
		(o.part && o.first !== o.last) ||
		[...q].length > 240
	)
		return
	const body: AsterNoteLookupBodyWritable = {
		q: q.trim() || undefined,
		pinned: pinned || undefined,
		date_from: o.first,
		date_until: dateShift(o.last, 1),
		time_field: o.time_field,
		day_part: o.part || undefined,
	}
	const phrase = o.phrase.trim()
	if (phrase && (o.time_field === 'recorded' || o.time_field === 'latest_recording')) {
		if ([...phrase].length > 120 || /[%_\\\p{Cc}]/u.test(phrase)) return
		body.transcript_contains = phrase
	}
	return body
}
export function manual(
	text: string,
	start: number,
	end: number,
	clock: string,
	zone: string,
	append: boolean,
): AsterNoteSegmentWritable | undefined {
	if (
		!text.trim() ||
		text.includes('\0') ||
		bytes(text) > 65536 ||
		!nonnegative(start) ||
		!nonnegative(end) ||
		end < start
	)
		return
	const when = clock ? zoned(zone).utc(clock) : undefined
	if (clock && !when) return
	return {
		text,
		client_id: crypto.randomUUID(),
		start_ms: start,
		end_ms: end,
		timing_estimated: true,
		captured_at: when,
		timezone: zone,
		append_to_article: append,
	}
}
export const pageParam = (v: string | null) => {
	const n = Number(v)
	return isId(n) && n <= 10000 ? n : 1
}
export function target(id: number, page = 1, match?: number, tab?: 'transcript' | 'preview') {
	const query = new URLSearchParams()
	if (page > 1) query.set('page', String(page))
	if (id && match) query.set('segment', String(match))
	if (id && (match || tab)) query.set('section', match ? 'transcript' : tab!)
	return '/notes' + (id ? '/' + id : '') + (query.size ? '?' + query : '')
}
