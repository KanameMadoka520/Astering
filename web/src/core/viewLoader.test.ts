import { describe, expect, it, vi } from 'vitest'
import { openView, recoveryProof, retryKind, retrySuffix, unlinkedRetry, viewPath } from './viewLoader'

const key = 'calendar/Calendar'
const index = 'calendar/Calendar=Calendar-XZDa4_00.js access/Login=Login-ddY8M_zA.js'
describe('page module recovery', () => {
	it('bounds manual retry identities to three without introducing other request parameters', () => {
		for (const bad of [0, -1, 1.5, 4, Infinity, NaN]) expect(retrySuffix(bad, true)).toBeUndefined()
		for (const attempt of [1, 2, 3]) {
			expect(retrySuffix(attempt, true)).toBe('?resume=' + attempt)
			expect(retrySuffix(attempt, false)).toBe('#resume' + attempt)
		}
	})
	it('permits a single generated entry on the current origin', () => {
		expect(viewPath(key, index)).toBe('/assets/Calendar-XZDa4_00.js')
		expect(viewPath(key, index + ' ' + index)).toBeUndefined()
		expect(viewPath('other/Calendar', index)).toBeUndefined()
		expect(viewPath('/../calendar/Calendar', index)).toBeUndefined()
		for (const other of [
			'https://other.example.test/Calendar-XZDa4_00.js',
			'../Calendar-XZDa4_00.js',
			'Calendar-abc.js',
			'Calendar-XZDa4_00.css',
			'Calendar-XZDa4_00.js?origin=private',
			'Calendar-XZDa4_00.js#resume',
			'a/../api/v2/assets/Calendar-XZDa4_00.js',
			'x.x-aaaa_aaa.js',
		])
			expect(viewPath(key, key + '=' + other)).toBeUndefined()
	})
	it('only treats resource failures as transport errors', () => {
		expect(retryKind(new TypeError('Importing a module script failed.'))).toBe('normal')
		expect(retryKind(new TypeError('error loading dynamically imported module: test'))).toBe('normal')
		expect(retryKind(new TypeError('Failed to fetch dynamically imported module: test'))).toBe('fragment')
		expect(retryKind(new Error('Unable to preload CSS for test'))).toBe('style')
		for (const other of [
			null,
			new Error('Failed to fetch'),
			new TypeError('Cannot access component'),
			'Importing a module script failed.',
			new SyntaxError('unexpected token'),
		])
			expect(retryKind(other)).toBeUndefined()
	})
	it('requires positive evidence before retrying concealed failures', () => {
		for (const status of [502, 503, 504]) expect(recoveryProof(status, false)).toBe('transient')
		for (const status of [undefined, 0]) expect(recoveryProof(status, false)).toBe('verify')
		for (const status of [200, 302, 401, 403, 404, 429, 500])
			expect(recoveryProof(status, false)).toBeUndefined()
		for (const status of [undefined, 0, 503]) expect(recoveryProof(status, true)).toBeUndefined()
	})
	it('requires user intent, the exact leaf and a transient script failure without a preload link', () => {
		const url = 'https://test.invalid/assets/Calendar-XZDa4_00.js'
		const message = 'Failed to fetch dynamically imported module: ' + url
		const failure = new TypeError(message)
		const timing = { initiatorType: 'script', responseStatus: 503, redirectStart: 0 }
		for (const responseStatus of [502, 503, 504])
			expect(unlinkedRetry(true, failure, url, { ...timing, responseStatus })).toBe(true)
		for (const responseStatus of [0, 200, 302, 401, 403, 404, 429, 500])
			expect(unlinkedRetry(true, failure, url, { ...timing, responseStatus })).toBe(false)
		expect(unlinkedRetry(false, failure, url, timing)).toBe(false)
		expect(unlinkedRetry(true, failure, url)).toBe(false)
		expect(unlinkedRetry(true, new Error(message), url, timing)).toBe(false)
		expect(unlinkedRetry(true, failure, url, { ...timing, redirectStart: 1 })).toBe(false)
		for (const initiatorType of ['link', 'fetch', 'other'])
			expect(unlinkedRetry(true, failure, url, { ...timing, initiatorType })).toBe(false)
		for (const suffix of ['?reload', '#resume1', '/path', ' '])
			expect(unlinkedRetry(true, new TypeError(message + suffix), url, timing)).toBe(false)
	})
	it('returns the original resolved view and never repeats application exceptions', async () => {
		const value = { default: () => 0 }
		const run = vi.fn().mockResolvedValue(value)
		expect(await openView(key, run)).toBe(value)
		expect(run).toHaveBeenCalledOnce()
		const fail = vi.fn().mockRejectedValue(new Error('component'))
		await expect(openView(key, fail)).rejects.toThrow('component')
		expect(fail).toHaveBeenCalledOnce()
	})
})
