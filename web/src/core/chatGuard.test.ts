import { afterEach, describe, expect, it, vi } from 'vitest'
import { hasChatDrafts, registerChatCheck } from './chatGuard'
import { Navigation } from './navigation.svelte'
import { composition, clearComposition, promote } from '../conversations/composition.svelte'
import type { Session } from './session'

function browser() {
	let onClose: ((event: BeforeUnloadEvent) => void) | undefined
	const close = () => {
		const event = { preventDefault: vi.fn(), returnValue: false } as unknown as BeforeUnloadEvent
		onClose?.(event)
		return event.returnValue
	}
	const events = {
		addEventListener(name: string, fn: typeof onClose) {
			if (name === 'beforeunload') onClose = fn
		},
		removeEventListener(name: string, fn: typeof onClose) {
			if (name === 'beforeunload' && onClose === fn) onClose = undefined
		},
	}
	vi.stubGlobal('window', events)
	vi.stubGlobal('location', new URL('https://lab.invalid/ai'))
	vi.stubGlobal('history', { state: {}, replaceState: vi.fn(), pushState: vi.fn() })
	return { nav: new Navigation(), close, active: () => !!onClose }
}
function account() {
	const owner = new AbortController()
	return { session: { signal: owner.signal } as Session, owner }
}
afterEach(() => vi.unstubAllGlobals())

describe('document guard for in-memory chat', () => {
	it('ignores a clean tab and invalidates checks on logout', () => {
		const { session, owner } = account()
		const other = account()
		expect(hasChatDrafts(session)).toBe(false)
		registerChatCheck(session, () => true)
		expect(hasChatDrafts(other.session)).toBe(false)
		expect(hasChatDrafts(session)).toBe(true)
		owner.abort()
		registerChatCheck(session, () => true)
		expect(hasChatDrafts(session)).toBe(false)
	})
	it('keeps unsent whitespace and pending work isolated through promotion and dismissal', () => {
		const { session, owner } = account()
		const entry = composition(session, '')
		expect(hasChatDrafts(session)).toBe(false)
		entry.text = ' '
		promote(session, 'local')
		expect(hasChatDrafts(session)).toBe(true)
		entry.text = ''
		entry.pending = true
		expect(hasChatDrafts(session)).toBe(true)
		entry.pending = false
		expect(hasChatDrafts(session)).toBe(false)
		entry.text = 'draft'
		clearComposition(session, 'local')
		expect(hasChatDrafts(session)).toBe(false)
		owner.abort()
	})
	it('allows the guide, rail and history, but stops a real document change', () => {
		const { nav, close, active } = browser()
		expect(active()).toBe(false)
		const release = nav.guardReload(() => false)
		expect(active()).toBe(true)
		expect(nav.clean()).toBe(true)
		expect(nav.mayLeave()).toBe(true)
		expect(nav.canReload()).toBe(false)
		expect(close()).toBe(true)
		nav.go('/drive')
		expect(nav.url.pathname).toBe('/drive')
		release()
		expect(active()).toBe(false)
		expect(nav.canReload()).toBe(true)
	})
	it('preserves independent guards on cleanup and removes every listener on sign out', () => {
		const { nav, active } = browser()
		const normal = nav.guard(() => false)
		const release = nav.guardReload(() => false)
		release()
		expect(active()).toBe(true)
		expect(nav.clean()).toBe(false)
		const other = nav.guardReload(() => false)
		normal()
		expect(active()).toBe(true)
		expect(nav.clean()).toBe(true)
		expect(nav.canReload()).toBe(false)
		nav.afterSignOut()
		expect(active()).toBe(false)
		expect(nav.canReload()).toBe(true)
		other()
	})
})
