import { afterEach, describe, expect, it, vi } from 'vitest'
import { Navigation } from './navigation.svelte'

const origin = 'https://lab.invalid'
const position = {
	date: '2026-11-08',
	view: 'week',
}

function browser(path: string) {
	const history = {
		state: {},
		replaceState: vi.fn(),
		pushState: vi.fn(),
		back: vi.fn(),
	}
	vi.stubGlobal('history', history)
	vi.stubGlobal('location', new URL(path, origin))
	vi.stubGlobal('window', {
		addEventListener: vi.fn(),
		removeEventListener: vi.fn(),
	})
	const nav = new Navigation()
	history.replaceState.mockClear()
	return { nav, history }
}

afterEach(() => vi.unstubAllGlobals())

describe('Opening task details with page parameters', () => {
	it('adds the page context to the same history entry as the task and retains filters', () => {
		const base = '/calendar?project=2&at=08%3A15&days=3&selected=2026-11-09&x=1&x=2#slot'
		const { nav, history } = browser(base)
		nav.select(32, false, position)
		const link = new URL(base, origin)
		link.searchParams.set('date', position.date)
		link.searchParams.set('view', position.view)
		link.searchParams.set('task', '32')
		expect(nav.url.href).toBe(link.href)
		expect(history.pushState).toHaveBeenCalledExactlyOnceWith(
			{ asteringIndex: 1, asteringDrawer: true },
			'',
			link,
		)
		expect(history.replaceState).not.toHaveBeenCalled()
		history.state = { asteringDrawer: true }
		nav.select(null)
		expect(history.back).toHaveBeenCalledOnce()
	})

	it('does not change the location or history when the leave guard declines', () => {
		const { nav, history } = browser('/calendar')
		const guard = vi.fn(() => false)
		nav.guard(guard)
		nav.select(32, false, position)
		expect(guard).toHaveBeenCalledExactlyOnceWith(false)
		expect(nav.url.href).toBe(origin + '/calendar')
		expect(history.pushState).not.toHaveBeenCalled()
		expect(history.replaceState).not.toHaveBeenCalled()
	})
	it('exposes the same navigation position after canonicalizing a new location', () => {
		const { nav } = browser('/calendar')
		const first = nav.historyIndex
		nav.go('/projects/7')
		const second = nav.historyIndex
		nav.go('/projects/7/35', true)
		expect(second).toBe(first + 1)
		expect(nav.historyIndex).toBe(second)
	})
})
