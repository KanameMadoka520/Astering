import { describe, expect, it, vi } from 'vitest'
import { scrolledStation } from './stations'

function trackAt(offset: number, rtl: boolean) {
	const clientWidth = 210
	const children = Array.from({ length: 10 }, (_, index) => {
		const start = 10 + index * 100 - offset
		const end = start + 80
		return {
			getBoundingClientRect: vi.fn(() =>
				rtl ? { left: clientWidth - end, right: clientWidth - start } : { left: start, right: end },
			),
		}
	})
	return {
		clientWidth,
		scrollWidth: 1000,
		scrollLeft: rtl ? -offset : offset,
		getBoundingClientRect: vi.fn(() => ({ left: 0, right: clientWidth })),
		children,
	}
}

describe.each([false, true])('station selection with RTL = %s', (rtl) => {
	it('selects the final lane at the trailing edge without reading any bounds', () => {
		const track = trackAt(789, rtl)
		expect(scrolledStation(track, 2, rtl)).toBe(9)
		expect(track.getBoundingClientRect).not.toHaveBeenCalled()
		expect(track.children.every((lane) => lane.getBoundingClientRect.mock.calls.length === 0)).toBe(true)
	})

	it('uses lane centers past the inline start edge when jumping in either direction', () => {
		expect(scrolledStation(trackAt(100, rtl), 0, rtl)).toBe(1)
		expect(scrolledStation(trackAt(550, rtl), 1, rtl)).toBe(6)
		expect(scrolledStation(trackAt(350, rtl), 8, rtl)).toBe(4)
	})

	it('checks only the active lane and its neighbor when the active lane is still correct', () => {
		const track = trackAt(300, rtl)
		expect(scrolledStation(track, 3, rtl)).toBe(3)
		expect(track.getBoundingClientRect).toHaveBeenCalledOnce()
		expect(track.children.map((lane) => lane.getBoundingClientRect.mock.calls.length)).toEqual([
			0, 0, 1, 1, 0, 0, 0, 0, 0, 0,
		])
	})
})
