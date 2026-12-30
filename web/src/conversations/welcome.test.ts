import { describe, it, expect } from 'vitest'
import type { Session } from '../core/session'
import { composition, promote } from './composition.svelte'
import { starts, outgoing } from './welcome'

describe('first message', () => {
	it('supports four bilingual drafts without profile overrides', () => {
		expect(new Set(starts.map((entry) => entry.id)).size).toBe(4)
		expect(starts.every((entry) => [...entry.label, ...entry.prompt].every((v) => v.trim()))).toBe(true)
		expect(starts.every((entry) => !('options' in entry) && !('plan' in entry))).toBe(true)
	})
	it('supplies a file request only for a deliberate submission with attachments', () => {
		expect(outgoing('  ', 0, true)).toBe('')
		expect(outgoing('  ', 1, true)).toContain('文件')
		expect(outgoing('  ', 1, false)).toContain('files')
		expect(outgoing('  Keep me ', 3, false)).toBe('Keep me')
	})
	it('moves the exact pending request on materialization, isolated by session', () => {
		const controller = new AbortController()
		const first = { signal: controller.signal } as Session
		const second = { signal: new AbortController().signal } as Session
		const draft = composition(first, '')
		draft.text = 'private'
		draft.pending = true
		draft.attempt = { text: draft.text, request: 'bounded', token: 'new-key' }
		expect(promote(first, 'created')).toBe(draft)
		expect(composition(first, 'created').attempt?.token).toBe('new-key')
		expect(composition(first, '').text).toBe('')
		expect(composition(second, 'created').text).toBe('')
		controller.abort()
		expect(composition(first, 'created').text).toBe('')
	})
})
