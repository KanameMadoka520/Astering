import { afterEach, describe, it, expect, vi } from 'vitest'
import { observeErrors } from './diagnostics'

const here = 'https://test.invalid'
const file = here + '/assets/load.js'
function harness() {
	const target = new EventTarget()
	vi.stubGlobal('window', target)
	vi.stubGlobal('location', { origin: here })
	vi.stubGlobal('navigator', { onLine: true })
	const ctl = new AbortController()
	const send = vi.fn(async (_kind: string) => {
		throw Error('offline')
	})
	observeErrors(ctl.signal, send)
	const trigger = (reason: unknown, filename?: string, blocked = false) => {
		const e = filename
			? Object.assign(new Event('error', { cancelable: true }), { filename, error: reason })
			: Object.assign(new Event('unhandledrejection', { cancelable: true }), { reason })
		if (blocked) e.preventDefault()
		target.dispatchEvent(e)
	}
	return { ctl, send, trigger }
}
afterEach(() => vi.unstubAllGlobals())
describe('bounded browser error categories', () => {
	it('keeps only a fixed type, throttles repeats, and stops on sign out', () => {
		const { ctl, send, trigger } = harness()
		trigger(new TypeError('secret'), file)
		trigger(new TypeError('different error'), file)
		trigger(new SyntaxError('private note'), file + '?secret')
		trigger(Error('body'))
		ctl.abort()
		trigger(new RangeError('after abort'), file)
		expect(send.mock.calls).toEqual([['type'], ['syntax'], ['rejection']])
	})
	it('drops external scripts, non-errors, cancellations and offline failures', () => {
		const { send, trigger } = harness()
		trigger(Error('external'), 'https://test.invalid.example.org/assets/a.js')
		trigger('custom rejection')
		trigger(new DOMException('cancel', 'AbortError'))
		trigger(Error('hidden'), file, true)
		trigger(
			new Proxy(
				{},
				{
					getPrototypeOf() {
						throw Error('bad object')
					},
				},
			),
		)
		vi.stubGlobal('navigator', { onLine: false })
		trigger(new ReferenceError('offline'))
		expect(send).not.toHaveBeenCalled()
	})
})
