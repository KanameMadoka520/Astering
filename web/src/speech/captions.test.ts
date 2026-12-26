import { describe, expect, it } from 'vitest'
import { Captions, liveCommands, liveDictation } from './captions'

describe('dictation', () => {
	it('checks the exact logged-in connection, rate, model and live protocol', () => {
		const c = { id: 'shared-71', streaming: true, model: 'fixture', sample_rate: 16000 }
		const live = {
			...c,
			name: 'renamed',
			default: true,
			endpoint: 'shared:71',
			protocol: 'qwen-asr-realtime',
		}
		expect(liveDictation(c, [live])).toBe(true)
		expect(liveCommands(c, [live])).toBe(false)
		expect(liveCommands(c, [{ ...live, protocol: 'openai-realtime' }])).toBe(true)
		expect(liveDictation(c, [])).toBe(false)
		for (const change of [
			{ id: 'shared-72' },
			{ sample_rate: 24000 },
			{ model: 'another' },
			{ protocol: 'unknown' },
		]) {
			expect(liveDictation(c, [{ ...live, ...change }])).toBe(false)
			expect(liveCommands(c, [{ ...live, protocol: 'openai-realtime', ...change }])).toBe(false)
		}
	})
	it('never appends drafts and ignores out-of-order duplicates', () => {
		const feed = new Captions()
		feed.update('a', '临时', false)
		feed.update('b', '第二句', true)
		expect(feed.confirmed()).toEqual([])
		feed.update('a', '第一句', true)
		expect(feed.confirmed()).toEqual(['第一句', '第二句'])
		feed.update('a', '过期', false)
		feed.update('b', '第二句', true)
		feed.update('c', '半句话', false)
		feed.update('d', '最后一句', true)
		expect(feed.confirmed()).toEqual([])
		expect(feed.confirmed(true)).toEqual(['最后一句'])
		expect(feed.confirmed(true)).toEqual([])
	})
	it('bounds the visual preview without cutting the draft', () => {
		const feed = new Captions()
		const text = '确认'.repeat(500)
		feed.update('a', text, true)
		expect(feed.preview().length).toBe(240)
		expect(feed.confirmed()).toEqual([text])
	})
})
