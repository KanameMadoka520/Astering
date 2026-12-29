import { describe, expect, it } from 'vitest'
import type { Session } from '../core/session'
import { beginRun, manualRuns, settleRun } from './manualRuns'

function login() {
	const controller = new AbortController()
	const { signal } = controller
	const session = { signal, check: () => signal.throwIfAborted() } as Session
	return { controller, session }
}

describe('unconfirmed manual automation runs', () => {
	it('keeps the original request identity and revision until an acknowledgement', () => {
		const { session } = login()
		const first = beginRun(session, 'north', 4)
		const other = beginRun(session, 'south', 4)
		expect(other.request).not.toBe(first.request)
		expect(beginRun(session, 'north', 5)).toBe(first)
		expect(manualRuns(session).get('north')?.revision).toBe(4)
		settleRun(session, 'north', first)
		expect(manualRuns(session).has('north')).toBe(false)
		const next = beginRun(session, 'north', 5)
		expect(next.request).not.toBe(first.request)
		settleRun(session, 'north', first)
		expect(manualRuns(session).get('north')).toBe(next)
		expect(manualRuns(session).get('south')).toBe(other)
	})

	it('clears entries on logout without disturbing another login', () => {
		const a = login()
		const b = login()
		const plan = 'same-id'
		const pending = manualRuns(a.session)
		const first = beginRun(a.session, plan, 1)
		const second = beginRun(b.session, plan, 1)
		expect(first.request).not.toBe(second.request)
		a.controller.abort()
		expect(pending.size).toBe(0)
		expect(() => beginRun(a.session, plan, 1)).toThrow()
		settleRun(a.session, plan, first)
		expect(manualRuns(b.session).get(plan)).toBe(second)
	})
})
