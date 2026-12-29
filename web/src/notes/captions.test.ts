import { describe, expect, it } from 'vitest'
import { CAPTION_DRAFT_LIMIT, confirmCaption, rememberCaption } from './captions'
import type { UnconfirmedCaption } from './capture.svelte'

const draft = (n: number): UnconfirmedCaption => ({
	key: 'wire-' + n,
	text: 'Caption ' + n,
	recordingID: 'recording',
	connectionID: 'recognizer',
	clientID: 'segment-' + n,
	after: n * 10,
})

const full = () => Array.from({ length: CAPTION_DRAFT_LIMIT }, (_, index) => draft(index + 1))

describe('Interrupted caption drafts', () => {
	it('reports evictions only once successive interruptions exceed the limit', () => {
		let captions: UnconfirmedCaption[] = []
		const evicted = []
		for (let n = 1; n <= 7; n++) {
			const result = rememberCaption(captions, draft(n))
			captions = result.captions
			if (result.discarded) evicted.push(n)
		}
		expect(evicted).toEqual([6, 7])
		expect(captions).toEqual([3, 4, 5, 6, 7].map(draft))
	})

	it('deduplicates an exact recording and segment, preserving its original lookup cursor', () => {
		const original = full()
		const revised = { ...draft(2), key: 'later-wire', text: 'Updated interim', after: 50 }
		const update = rememberCaption(original, revised)
		expect(update.discarded).toBe(false)
		expect(update.captions).toEqual([
			draft(1),
			draft(3),
			draft(4),
			draft(5),
			{ ...revised, key: 'wire-2', after: 20 },
		])
		const other = rememberCaption(update.captions, { ...revised, recordingID: 'other-recording' })
		expect(other.discarded).toBe(true)
		expect(other.captions.filter((item) => item.clientID === revised.clientID)).toHaveLength(2)
	})

	it('clears only the confirmed text, ignores its duplicate and reuses that slot before discarding a draft', () => {
		const confirmed = confirmCaption(full(), 'wire-3')
		expect(confirmed).toEqual([draft(1), draft(2), { ...draft(3), text: '' }, draft(4), draft(5)])
		expect(rememberCaption(confirmed, { ...draft(3), key: 'later-wire' })).toEqual({
			captions: confirmed,
			discarded: false,
		})
		expect(rememberCaption(confirmed, draft(6))).toEqual({
			captions: [draft(1), draft(2), draft(4), draft(5), draft(6)],
			discarded: false,
		})
	})
})
