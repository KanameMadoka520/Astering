import { describe, it, expect, vi } from 'vitest'
import type { Session } from '../core/session'
import { composition, appendVoiceDraft, hasUnsent } from './composition.svelte'

const account = (controller = new AbortController()) => ({ signal: controller.signal }) as Session

describe('explicit transfer from voice control', () => {
	it('preserves the original message and its model and permissions, in one session only', () => {
		const session = account()
		const draft = composition(session, 'chat', 'Existing')
		draft.preset = 'reader'
		draft.connection = 'local'
		const enter = vi.fn(() => true)
		expect(appendVoiceDraft(session, 'chat', 'Please edit', enter)).toBe('inserted')
		expect(enter).toHaveBeenCalledOnce()
		expect(draft).toMatchObject({
			text: 'Existing\n\nPlease edit',
			voiceRevision: 1,
			preset: 'reader',
			connection: 'local',
		})
		expect(composition(account(), 'chat').text).toBe('')
	})
	it('checks authorization, session and buffer before navigation', () => {
		const enter = vi.fn(() => true),
			session = account()
		expect(appendVoiceDraft(session, 'unknown', 'words', enter)).toBe('blocked')
		expect(appendVoiceDraft(session, '', '  ', enter)).toBe('blocked')
		expect(appendVoiceDraft(Object.assign(account(), { guest: 7 }), '', 'words', enter)).toBe('blocked')
		expect(enter).not.toHaveBeenCalled()
		expect(hasUnsent(session)).toBe(false)
	})
	it('honours cancellation, a synchronous session change and a changing composer', () => {
		const controller = new AbortController(),
			session = account(controller)
		const draft = composition(session, 'one', 'first')
		expect(appendVoiceDraft(session, 'one', 'append', () => false)).toBe('stayed')
		expect(
			appendVoiceDraft(session, 'one', 'append', () => {
				draft.pending = true
				return true
			}),
		).toBe('blocked')
		draft.pending = false
		expect(
			appendVoiceDraft(session, 'one', 'append', () => {
				controller.abort()
				return true
			}),
		).toBe('stayed')
		expect(appendVoiceDraft(session, '', 'more', () => true)).toBe('blocked')
		expect(draft.text).toBe('first')
		expect(hasUnsent(session)).toBe(false)
	})
	it.each([
		{ failure: 'stale' },
		{ attempt: { token: 'old', request: 'abc', text: 'draft' } },
		{ parked: '' },
		{ keepEarlier: true },
		{ sending: true },
		{ pending: true },
	])('cannot overwrite a protected message %j', (fields) => {
		const session = account(),
			draft = composition(session, '', 'draft')
		Object.assign(draft, fields)
		expect(appendVoiceDraft(session, '', 'new', () => true)).toBe('blocked')
		expect(draft).toMatchObject({ ...fields, text: 'draft', voiceRevision: 0 })
	})
	it('counts the paragraph separator under the composer limit', () => {
		const session = account(),
			draft = composition(session, '', 'x'.repeat(11997))
		expect(appendVoiceDraft(session, '', 'xy', () => true)).toBe('full')
		expect(appendVoiceDraft(session, '', 'x', () => true)).toBe('inserted')
		expect(draft.text.length).toBe(12000)
	})
})
