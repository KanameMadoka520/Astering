import {describe, expect, it} from 'vitest'

import {MAX_TRANSCRIPT_BYTES, SpeechTranscript} from './speechTranscript'

describe('ordered speech transcript', () => {
	it('holds a fast second final until the first is confirmed and ignores late drafts', () => {
		const stream = new SpeechTranscript()
		expect(stream.update({id: 'first', text: '去星图', final: false})).toMatchObject({appended: '', preview: '去星图'})
		expect(stream.update({id: 'second', text: '写个想法。', final: true})).toMatchObject({
			appended: '', preview: '去星图\n写个想法。', partial: '去星图',
		})
		expect(stream.matches('写个想法。')).toBe(false)
		expect(stream.update({id: 'first', text: '去笔记。', final: true})).toMatchObject({
			preview: '', appended: '去笔记。\n写个想法。',
		})
		expect(stream.update({id: 'first', text: '去笔记。', final: true})).toBeUndefined()
		expect(stream.update({id: 'second', text: '旧草稿', final: false})).toBeUndefined()
		expect(stream.matches('去笔记。\n写个想法。')).toBe(true)
		expect(stream.update({id: 'second', text: '不一致', final: true})).toBe(false)
	})
	it('accepts retractions, validates the completed aggregate, and clears on rotation', () => {
		const stream = new SpeechTranscript()
		stream.update({id: '1', text: '错', final: false})
		stream.update({id: '1', text: '', final: true})
		expect(stream.update({id: '2', text: '好', final: true})).toMatchObject({appended: '好'})
		expect(stream.matches('好')).toBe(true)
		expect(stream.matches('好\n好')).toBe(false)
		stream.clear()
		expect(stream.matches('')).toBe(true)
		expect(stream.update({id: '2', text: '下一段', final: true})).toMatchObject({appended: '下一段'})
	})
	it('bounds UTF-8 bytes including newlines, accounting only for the latest draft', () => {
		const stream = new SpeechTranscript()
		const text = 'x'.repeat(MAX_TRANSCRIPT_BYTES - 4)
		stream.update({id: 'a', text, final: false})
		expect(stream.update({id: 'a', text, final: true})).toBeTruthy()
		expect(stream.update({id: 'b', text: '说', final: false})).toBeTruthy()
		expect(stream.update({id: 'b', text: '说话', final: true})).toBe(false)
	})
})
