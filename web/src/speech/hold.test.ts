import { it, expect, vi } from 'vitest'
import { Hold, HoldButton } from './hold.svelte'
it('discards turns released before the recorder is armed or while sliding to cancel', async () => {
	const early = new Hold(),
		slide = new Hold(),
		keep = new Hold()
	const stop = vi.fn()
	slide.stop = keep.stop = stop
	slide.discard = true
	early.finish()
	slide.finish()
	keep.finish()
	keep.finish()
	expect(await Promise.all([early.released, slide.released, keep.released])).toEqual([false, false, true])
	expect(stop).toHaveBeenCalledOnce()
})
it('accepts a single held finger, cancels vertical or sideways slides, preserves taps and keyboard', () => {
	vi.useFakeTimers()
	const bus = new EventTarget()
	vi.stubGlobal('window', bus)
	vi.stubGlobal('document', bus)
	try {
		const stop = vi.fn(),
			close = vi.fn(),
			start = vi.fn((h: Hold) => (h.stop = stop))
		const button = new HoldButton(() => true, start, close)
		const finger = {
			pointerId: 1,
			isPrimary: true,
			button: 0,
			pointerType: 'touch',
			clientX: 22,
			clientY: 100,
			currentTarget: { setPointerCapture: vi.fn() },
		} as unknown as PointerEvent & { currentTarget: HTMLButtonElement }
		const click = { detail: 1 } as MouseEvent
		button.down(finger)
		vi.advanceTimersByTime(349)
		button.up(finger)
		expect(button.eat(click)).toBe(false)
		expect(start).not.toHaveBeenCalled()
		for (const target of [{ clientX: 100 }, { clientY: 22 }]) {
			button.down(finger)
			vi.advanceTimersByTime(350)
			button.up({ ...finger, ...target } as PointerEvent)
			expect(button.eat(click)).toBe(true)
		}
		expect(close).toHaveBeenCalledTimes(2)
		expect(stop).not.toHaveBeenCalled()
		button.down(finger)
		vi.advanceTimersByTime(350)
		button.up(finger)
		expect(stop).toHaveBeenCalledOnce()
		expect(button.eat({ detail: 0 } as MouseEvent)).toBe(false)
		button.down(finger)
		vi.advanceTimersByTime(350)
		bus.dispatchEvent(new Event('pagehide'))
		expect(close).toHaveBeenCalledTimes(3)
	} finally {
		vi.useRealTimers()
		vi.unstubAllGlobals()
	}
})
