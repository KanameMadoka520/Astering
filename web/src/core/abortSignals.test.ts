import { afterEach, describe, expect, it, vi } from 'vitest'
import { installSignalAny } from './abortSignals'

const original = Object.getOwnPropertyDescriptor(AbortSignal, 'any')!

describe('earlier WebView cancellation', () => {
	afterEach(() => {
		Object.defineProperty(AbortSignal, 'any', original)
		vi.restoreAllMocks()
	})
	function olderEngine() {
		Reflect.deleteProperty(AbortSignal, 'any')
		installSignalAny()
	}
	it('leaves native implementations intact', () => {
		installSignalAny()
		expect(AbortSignal.any).toBe(original.value)
	})
	it('honours the first existing reason without changing the source', () => {
		olderEngine()
		const user = new AbortController()
		const first = AbortSignal.abort('left')
		const combined = AbortSignal.any([user.signal, first, AbortSignal.abort('lost')])
		expect(combined).not.toBe(first)
		expect(combined.reason).toBe('left')
		expect(user.signal.aborted).toBe(false)
		expect(AbortSignal.any([]).aborted).toBe(false)
	})
	it('propagates through nested scopes, unlinking on cancellation just once', () => {
		olderEngine()
		const login = new AbortController()
		const page = new AbortController()
		const later = new AbortController()
		const off = vi.spyOn(page.signal, 'removeEventListener')
		const shared = AbortSignal.any([login.signal, page.signal, page.signal])
		const resource = AbortSignal.any([shared, later.signal])
		const onCancel = vi.fn()
		resource.addEventListener('abort', onCancel)
		login.signal.dispatchEvent(new Event('abort'))
		expect(shared.aborted).toBe(false)
		login.abort(new DOMException('Session ended', 'AbortError'))
		expect(off).toHaveBeenCalledOnce()
		expect(resource.reason).toBe(login.signal.reason)
		later.abort()
		page.abort()
		expect(onCancel).toHaveBeenCalledOnce()
		expect(resource.reason).toBe(login.signal.reason)
	})
})
