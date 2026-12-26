import { vi, it, expect, afterEach } from 'vitest'
import { linkLifetime, watchGuest } from './lease'
const payload = { type: 2, project_id: 7, id: 16, hash: 'synthetic', iat: 2000000000, exp: 2000000060 }
function ttl(update: object) {
	return linkLifetime(
		'synthetic.' + btoa(JSON.stringify({ ...payload, ...update })) + '.test',
		7,
		16,
		'synthetic',
	)
}
it('renews only within the original share and measures the issued lifetime, independent of clock skew', () => {
	expect(ttl({})).toBe(60000)
	for (const changed of [
		{ type: 1 },
		{ id: 4 },
		{ project_id: 11 },
		{ hash: 'elsewhere' },
		{ iat: undefined },
		{ exp: 1 },
	])
		expect(ttl(changed)).toBe(0)
	expect(linkLifetime('invalid', 7, 16, 'synthetic')).toBe(0)
})
afterEach(() => {
	vi.useRealTimers()
	vi.unstubAllGlobals()
})
function watch(refresh: () => Promise<number>) {
	vi.useFakeTimers()
	const controller = new AbortController()
	const expire = vi.fn(() => controller.abort())
	const doc = Object.assign(new EventTarget(), { hidden: false })
	vi.stubGlobal('document', doc)
	vi.stubGlobal('window', Object.assign(new EventTarget(), { setTimeout: globalThis.setTimeout }))
	vi.stubGlobal('navigator', { onLine: true })
	watchGuest(controller.signal, 60000, refresh, expire)
	return { doc, controller, expire }
}
it('does not renew while hidden or after navigation and expires on a revoked credential', async () => {
	const refresh = vi.fn(async () => 0)
	const { doc, expire } = watch(refresh)
	doc.hidden = true
	await vi.advanceTimersByTimeAsync(50000)
	expect(refresh).not.toHaveBeenCalled()
	doc.hidden = false
	doc.dispatchEvent(new Event('visibilitychange'))
	window.dispatchEvent(new Event('online'))
	await vi.advanceTimersByTimeAsync(600000)
	expect(expire).toHaveBeenCalledTimes(1)
	expect(refresh).toHaveBeenCalledTimes(1)
})
it('delays retry for transient failures, then re-arms before expiry', async () => {
	const refresh = vi.fn(async () => 60000).mockRejectedValueOnce(new Error())
	const { controller, expire } = watch(refresh)
	await vi.advanceTimersByTimeAsync(49000)
	expect(refresh).toHaveBeenCalledTimes(1)
	await vi.advanceTimersByTimeAsync(46000)
	expect(refresh).toHaveBeenCalledTimes(3)
	controller.abort()
	await vi.advanceTimersByTimeAsync(90000)
	expect(refresh).toHaveBeenCalledTimes(3)
	expect(expire).not.toHaveBeenCalled()
})
