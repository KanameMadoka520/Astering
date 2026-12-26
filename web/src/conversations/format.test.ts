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
		expect(speed(step)).toEqual({ mode: 'stream', rate: 20 })
		expect(speed({ ...step, streaming: false })?.mode).toBe('request')
		expect(speed({ ...step, tool_calls: [{}] })).toBeUndefined()
		expect(speed({ ...step, usage: { partial: true, reported: true, output: 21 } })).toBeUndefined()
		expect(speed({ ...step, usage: undefined })).toBeUndefined()
		expect(
			speed({
				...step,
				first_text_ms: 600,
				usage: { reported: true, reasoning_reported: true, reasoning: 10, output: 21 },
			}),
		).toEqual({ mode: 'visible', rate: 20 })
	})
})
