import { afterEach, expect, it, vi } from 'vitest'
import { observeLane } from './laneVisibility'

afterEach(() => vi.unstubAllGlobals())

it('shares a track observer and forwards only the final visibility for each lane', () => {
	const root = {} as HTMLElement
	const cover = vi.fn<() => Element | null>(() => null)
	const left = { parentElement: root, querySelector: cover } as unknown as HTMLElement
	const right = { parentElement: root, querySelector: cover } as unknown as HTMLElement
	const leftChanged = vi.fn()
	const rightChanged = vi.fn()
	const observe = vi.fn()
	const unobserve = vi.fn()
	const disconnect = vi.fn()
	type Entry = Pick<IntersectionObserverEntry, 'target' | 'isIntersecting'>
	let deliver: (entries: Entry[]) => void = () => {}
	const observer = vi.fn(function (callback: typeof deliver) {
		deliver = callback
		return { observe, unobserve, disconnect }
	})
	vi.stubGlobal('IntersectionObserver', observer)
	vi.stubGlobal('window', { innerWidth: 390 })
	const stopLeft = observeLane(left, leftChanged)!
	const stopRight = observeLane(right, rightChanged)!
	expect(observer).toHaveBeenCalledExactlyOnceWith(expect.any(Function), { root, rootMargin: '0px -24px' })
	expect(observe.mock.calls).toEqual([[left], [right]])
	const entry = (target: HTMLElement, isIntersecting: boolean): Entry => ({ target, isIntersecting })
	deliver([entry(left, false), entry(right, false), entry(left, true)])
	expect(leftChanged.mock.calls).toEqual([[true]])
	expect(rightChanged.mock.calls).toEqual([[false]])
	cover.mockReturnValue({} as Element)
	deliver([entry(left, false), entry(right, true)])
	expect(leftChanged).toHaveBeenLastCalledWith(false, true)
	deliver([entry(right, false)])
	expect(rightChanged).toHaveBeenLastCalledWith(false, true)
	expect(leftChanged).toHaveBeenLastCalledWith(false)
	leftChanged.mockClear()
	stopLeft()
	deliver([entry(left, false)])
	expect(leftChanged).not.toHaveBeenCalled()
	expect(unobserve).toHaveBeenCalledWith(left)
	expect(disconnect).not.toHaveBeenCalled()
	stopRight()
	expect(disconnect).toHaveBeenCalledOnce()
})

it('keeps lanes usable if intersection observation is unavailable', () => {
	vi.stubGlobal('IntersectionObserver', undefined)
	const update = vi.fn()
	expect(observeLane({ parentElement: {} } as HTMLElement, update)).toBeUndefined()
	expect(update).toHaveBeenCalledExactlyOnceWith(true)
})
