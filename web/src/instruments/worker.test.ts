import { afterEach, describe, expect, it, vi } from 'vitest'
import { activateWorker, waitingWorker, workerVersion } from './worker'

const origin = 'https://app.example.test'
function registration(worker: Partial<ServiceWorker>) {
	vi.stubGlobal('location', { origin })
	vi.stubGlobal('window', globalThis)
	vi.stubGlobal('navigator', {
		serviceWorker: { getRegistration: async () => ({ waiting: worker }) },
	})
}
afterEach(() => {
	vi.useRealTimers()
	vi.unstubAllGlobals()
})

describe('waiting web app', () => {
	it('requires the requested controller, not an unrelated tab taking control', async () => {
		vi.useFakeTimers()
		const sw = Object.assign(new EventTarget(), { controller: new EventTarget() })
		vi.stubGlobal('navigator', { serviceWorker: sw })
		const send = vi.fn()
		const worker = Object.assign(new EventTarget(), { state: 'installed', postMessage: send })
		const signal = new AbortController().signal
		const activation = activateWorker(worker as unknown as ServiceWorker, signal)
		expect(send).toHaveBeenCalledExactlyOnceWith('skipWaiting')
		sw.dispatchEvent(new Event('controllerchange'))
		await vi.advanceTimersByTimeAsync(500)
		expect(vi.getTimerCount()).toBe(1)
		sw.controller = worker
		sw.dispatchEvent(new Event('controllerchange'))
		expect(await activation).toBe(true)
		expect(vi.getTimerCount()).toBe(0)
	})
	it('does not reload on timeout, revoked permission, cancelled work or a replaced worker', async () => {
		vi.useFakeTimers()
		vi.stubGlobal('navigator', { serviceWorker: new EventTarget() })
		for (const reason of ['timeout', 'denied', 'cancel', 'replaced']) {
			const worker = Object.assign(new EventTarget(), {
				state: 'installed',
				postMessage() {
					if (reason === 'denied') throw new DOMException('Unavailable')
				},
			})
			const controller = new AbortController()
			const pending = activateWorker(worker as unknown as ServiceWorker, controller.signal)
			if (reason === 'replaced') {
				worker.state = 'redundant'
				worker.dispatchEvent(new Event('statechange'))
			}
			if (reason === 'cancel') controller.abort()
			if (reason === 'timeout') await vi.advanceTimersByTimeAsync(6001)
			expect(await pending).toBe(false)
			expect(vi.getTimerCount()).toBe(0)
		}
	})
	it('accepts only the installed first-party script for the app', async () => {
		const worker: Partial<ServiceWorker> = { state: 'installed', scriptURL: origin + '/sw.js' }
		registration(worker)
		expect(await waitingWorker()).toBe(worker)
		for (const url of [origin + '/sw.js?next=1', origin + '/x/sw.js', 'https://other.example.test/sw.js']) {
			registration({ ...worker, scriptURL: url })
			expect(await waitingWorker()).toBeUndefined()
		}
		registration({ ...worker, state: 'redundant' })
		expect(await waitingWorker()).toBeUndefined()
	})
	it('limits the lookup even when the browser never resolves a registration', async () => {
		vi.useFakeTimers()
		vi.stubGlobal('window', globalThis)
		vi.stubGlobal('navigator', { serviceWorker: { getRegistration: () => new Promise(() => {}) } })
		const check = waitingWorker()
		await vi.advanceTimersByTimeAsync(1201)
		expect(await check).toBeUndefined()
		expect(vi.getTimerCount()).toBe(0)
	})
	it('does not use a delayed worker response after cancellation or activate it', async () => {
		const actions: string[] = []
		let answer!: MessagePort
		const worker = {
			postMessage(message: string, ports: MessagePort[]) {
				actions.push(message)
				answer = ports[0]
			},
		} as unknown as ServiceWorker
		const signal = new AbortController()
		const pending = workerVersion(worker, signal.signal)
		signal.abort()
		answer.postMessage({ version: 'v99.0.0-aster.1' })
		answer.close()
		expect(await pending).toBeUndefined()
		expect(actions).toEqual(['getVersion'])
	})
	it('ignores silent workers and unexpected response types', async () => {
		const worker = {
			postMessage(_: string, ports: MessagePort[]) {
				ports[0].postMessage({ version: 42 })
				ports[0].close()
			},
		} as unknown as ServiceWorker
		expect(await workerVersion(worker, new AbortController().signal)).toBeUndefined()
		vi.useFakeTimers()
		const noAnswer = {
			postMessage(_: string, ports: MessagePort[]) {
				ports[0].close()
			},
		} as unknown as ServiceWorker
		const pending = workerVersion(noAnswer, new AbortController().signal)
		await vi.advanceTimersByTimeAsync(1201)
		expect(await pending).toBeUndefined()
		expect(vi.getTimerCount()).toBe(0)
	})
})
