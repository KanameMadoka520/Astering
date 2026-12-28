import { describe, expect, it } from 'vitest'
import { speed, stamp, size } from './format'

describe('public conversation metrics', () => {
	it('sets explicit GMT+8 timestamps including date changes', () => {
		expect(stamp('2026-03-04T22:17:12Z')).toBe('2026-03-05 06:17:12 GMT+8')
		expect(stamp('0001-01-01T00:00:00Z')).toBe('')
		expect(stamp(undefined)).toBe('')
		expect(size(undefined)).toBe('—')
	})
	it('never estimates speed from character count, partial data or tool delta timings', () => {
		const step = {
			duration_ms: 1100,
			streaming: true,
			first_token_ms: 100,
			usage: { reported: true, output: 21 },
		}
		expect(speed(step)).toEqual({ mode: 'stream', rate: 20, tokens: 21, durationMs: 1000 })
		expect(speed({ ...step, streaming: false })).toEqual({
			mode: 'request',
			rate: (21 * 1000) / 1100,
			tokens: 21,
			durationMs: 1100,
		})
		expect(speed({ ...step, tool_calls: [{}] })).toEqual({ rate: null, reason: 'tools' })
		expect(speed({ ...step, usage: { partial: true, reported: true, output: 21 } })).toEqual({
			rate: null,
			reason: 'usage',
		})
		expect(speed({ ...step, usage: undefined })).toEqual({ rate: null, reason: 'usage' })
		const inputOnly = { reported: true, output_reported: false, output: 0 }
		expect(speed({ ...step, usage: inputOnly })).toEqual({
			rate: null,
			reason: 'usage',
		})
		expect(speed({ ...step, usage: { reported: true, output: 0 } })).toEqual({ rate: null, reason: 'short' })
		expect(speed({ ...step, first_token_ms: step.duration_ms })).toEqual({ rate: null, reason: 'timing' })
		expect(
			speed({
				...step,
				first_text_ms: 600,
				usage: { reported: true, reasoning_reported: true, reasoning: 10, output: 21 },
			}),
		).toEqual({ mode: 'visible', rate: 20, tokens: 11, durationMs: 500 })
	})
})
