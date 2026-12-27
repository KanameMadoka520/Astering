import { afterEach, describe, expect, it, vi } from 'vitest'
import { firstProfile } from './firstProfile'

describe('first GET /user after a credential was issued', () => {
	afterEach(() => {
		vi.useRealTimers()
	})
	it('reads only once more on a fetch failure', async () => {
		vi.useFakeTimers()
		const response = new Response('{}')
		const read = vi.fn().mockRejectedValueOnce(new TypeError()).mockResolvedValue(response)
		const pending = firstProfile(read, new AbortController().signal, () => true)
		await vi.advanceTimersByTimeAsync(80)
		expect(read).toHaveBeenCalledTimes(1)
		await vi.runAllTimersAsync()
		await expect(pending).resolves.toBe(response)
		expect(read).toHaveBeenCalledTimes(2)
	})
	it('returns a second transport failure to the sign-in form', async () => {
		vi.useFakeTimers()
		const issue = new TypeError('network')
		const read = vi.fn().mockRejectedValue(issue)
		const pending = expect(firstProfile(read, new AbortController().signal, () => true)).rejects.toBe(issue)
		await vi.runAllTimersAsync()
		await pending
		expect(read).toHaveBeenCalledTimes(2)
	})
	it.each(['signal', 'identity'])('cancels the delay on %s changes', async (reason) => {
		vi.useFakeTimers()
		const cancel = new AbortController()
		let current = true
		const read = vi.fn().mockRejectedValue(new TypeError())
		const pending = expect(firstProfile(read, cancel.signal, () => current)).rejects.toMatchObject({
			name: 'AbortError',
		})
		await vi.advanceTimersByTimeAsync(80)
		if (reason === 'signal') cancel.abort()
		else current = false
		await vi.runAllTimersAsync()
		await pending
		expect(read).toHaveBeenCalledTimes(1)
	})
	it.each([200, 401, 403, 412, 429, 500, 502])('does not retry HTTP %i or invalid JSON', async (status) => {
		const response = new Response('!', { status })
		const read = vi.fn().mockResolvedValue(response)
		const result = await firstProfile(read, new AbortController().signal, () => true)
		expect(result.status).toBe(status)
		await expect(result.json()).rejects.toBeInstanceOf(SyntaxError)
		expect(read).toHaveBeenCalledTimes(1)
	})
})
