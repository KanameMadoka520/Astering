import { describe, it, expect } from 'vitest'
import type { Session } from '../core/session'
import { composition, promote } from './composition.svelte'
import { starts, suggestedPlan, outgoing } from './welcome'

describe('first message', () => {
	it('supports four bilingual drafts and only switches plan when identified', () => {
		expect(new Set(starts.map((entry) => entry.id)).size).toBe(4)
		expect(starts.every((entry) => [...entry.label, ...entry.prompt].every((v) => v.trim()))).toBe(true)
		expect(starts.filter((entry) => entry.plan).map((entry) => entry.id)).toEqual(['break-down', 'create'])
	})
	it('keeps restrictions, model and budget while requesting individual approvals', () => {
		const initial = {
			approval: 'unattended' as const,
			mode: 'write' as const,
			connection_id: 'example',
			project_id: 7,
			write_project_ids: [7, 9],
			allow_delete: true,
			max_rounds: 2,
			token_budget: 160,
			search_mode: 'off' as const,
			stop_at_segment_limit: true,
			tool_modules: { project_tasks: 'read' as const, notes: 'off' as const },
		}
		const next = suggestedPlan(
			{ id: 'custom-read', options: initial },
			{ id: 'plan', options: { max_rounds: 12 } },
		)
		expect(next.options).toEqual({ ...initial, approval: 'review', allow_delete: false })
		expect(initial.approval).toBe('unattended')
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
