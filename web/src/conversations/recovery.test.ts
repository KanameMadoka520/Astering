import { describe, expect, it } from 'vitest'
import type { ChatTurn } from '@sdk/types.gen'
import { continuation } from './recovery'

describe('cross-version recovery controls', () => {
	it.each(['failed', 'interrupted', 'stopped'])('requires an explicit server retry flag for %s', (status) => {
		const last = { status, result: { error_code: 'MODEL_HTTP_500' } } as ChatTurn
		expect(continuation(last, true).retry).toBe(false)
		expect(continuation({ ...last, retryable: true }, false).retry).toBe(true)
	})
	it.each(['uncertain', 'external', 'incompatible', 'future_boundary'])('blocks %s', (resume_policy) => {
		const last = { status: 'awaiting_approval', retryable: true, resume_policy } as ChatTurn
		for (const zh of [true, false]) {
			expect(continuation(last, zh)).toMatchObject({ retry: false, stop: true, recheck: false })
			expect(continuation({ ...last, status: 'interrupted' }, zh)).toMatchObject({
				retry: false,
				stop: false,
			})
		}
	})
	it('shows a second review for legacy changes', () => {
		const last = { status: 'awaiting_approval', resume_policy: 'recheck' } as ChatTurn
		expect(continuation(last, true)).toMatchObject({ recheck: true, stop: false, locked: false })
		expect(continuation(last, true).message).toContain('再次确认')
		expect(continuation(last, false).message).toContain('again')
		expect(continuation(undefined, false).message).toBe('')
	})
})
