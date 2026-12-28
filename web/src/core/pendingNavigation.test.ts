import { afterEach, describe, expect, it, vi } from 'vitest'
import { PendingNavigation } from './pendingNavigation'

function attempt() {
	vi.useFakeTimers()
	const win = new EventTarget()
	vi.stubGlobal('window', win)
	const life = new AbortController()
	const navigation = new PendingNavigation()
	expect(navigation.wait).toBeUndefined()
	navigation.begin(life.signal)
	const decision = navigation.wait!
	return {
		navigation,
		life,
		decision,
		page: (name: 'pagehide' | 'pageshow', persisted: boolean) =>
			win.dispatchEvent(Object.assign(new Event(name), { persisted })),
	}
}

describe('new reads during document navigation', () => {
	afterEach(() => {
		vi.useRealTimers()
		vi.unstubAllGlobals()
	})
	it('blocks late starts in a discarded document, including a second leave', async () => {
		const { navigation, life, decision, page } = attempt()
		navigation.begin(life.signal)
		expect(navigation.wait).toBe(decision)
		page('pagehide', false)
		expect(vi.getTimerCount()).toBe(0)
		await expect(decision).resolves.toBe(false)
		page('pageshow', true)
		await expect(navigation.wait).resolves.toBe(false)
	})
	it('allows new reads after returning from the back-forward cache', async () => {
		const { navigation, decision, page } = attempt()
		page('pagehide', true)
		expect(vi.getTimerCount()).toBe(0)
		await vi.advanceTimersByTimeAsync(5000)
		expect(navigation.wait).toBe(decision)
		page('pageshow', true)
		await expect(decision).resolves.toBe(true)
		expect(navigation.wait).toBeUndefined()
	})
	it('releases reads after a cancelled prompt without waiting for pageshow', async () => {
		const { navigation, decision, life, page } = attempt()
		page('pageshow', false)
		expect(navigation.wait).toBe(decision)
		await vi.runAllTimersAsync()
		await expect(decision).resolves.toBe(true)
		expect(navigation.wait).toBeUndefined()
		navigation.begin(life.signal)
		expect(navigation.wait).not.toBe(decision)
		life.abort()
		await expect(navigation.wait).resolves.toBe(false)
	})
	it('removes pending work at logout even if a cached page returns', async () => {
		const { life, decision, page } = attempt()
		page('pagehide', true)
		life.abort()
		page('pageshow', true)
		await expect(decision).resolves.toBe(false)
		expect(vi.getTimerCount()).toBe(0)
	})
})
