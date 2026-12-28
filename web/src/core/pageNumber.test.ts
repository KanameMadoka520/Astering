import { describe, expect, it, vi } from 'vitest'
import { pageAddress, pageNumber, reconcilePage } from './pageNumber'
import type { Navigation } from './navigation.svelte'

describe('directory page navigation', () => {
	it('does not interpret fractional, non-decimal, negative or unsafe page numbers', () => {
		for (const value of [null, '', '0', '-6', '2.1', '+3', '08', '2e3', '0x11', '9007199254740993'])
			expect(pageNumber(value)).toBe(1)
		expect(pageNumber('37')).toBe(37)
	})
	it('resolves an empty final page with replace without disturbing unrelated route state', () => {
		const url = new URL('https://lab.invalid/directory?a=x&a=y&page=7&page=2#area')
		const go = vi.fn()
		const nav = { url, go } as unknown as Navigation
		reconcilePage(nav, 4)
		expect(go).toHaveBeenCalledWith('https://lab.invalid/directory?a=x&a=y&page=4#area', true)
		expect(url.searchParams.getAll('page')).toEqual(['7', '2'])
		expect(pageAddress(url, 1)).toBe('https://lab.invalid/directory?a=x&a=y#area')
	})
	it('does not create an extra navigation for a page already in range', () => {
		const go = vi.fn()
		const nav = { url: new URL('https://lab.invalid/directory?page=2'), go } as unknown as Navigation
		reconcilePage(nav, 2)
		expect(go).not.toHaveBeenCalled()
		reconcilePage(nav, 0)
		expect(go).toHaveBeenCalledWith('https://lab.invalid/directory', true)
	})
})
