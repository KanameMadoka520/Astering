import { afterEach, describe, expect, it, vi } from 'vitest'
import { waitingWorker, workerVersion } from './worker'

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
