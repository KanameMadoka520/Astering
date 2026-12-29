import { afterEach, describe, expect, it, vi } from 'vitest'
import { activateWorker, beforeAccountChange, resumeWorker, waitingWorker, workerVersion } from './worker'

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
	vi.unstubAllEnvs()
})

describe('changing accounts while another document is closing', () => {
	function setup() {
		vi.stubEnv('PROD', true)
		vi.stubGlobal('window', globalThis)
		vi.stubGlobal('isSecureContext', true)
		vi.stubGlobal('location', { origin })
		const postMessage = vi.fn()
		const controller = { scriptURL: origin + '/sw.js', postMessage }
		const sw = Object.assign(new EventTarget(), { controller, getRegistration: vi.fn() })
		vi.stubGlobal('navigator', { serviceWorker: sw })
		return { sw, postMessage }
	}
	it('waits for the worker to finish only when a response is still in flight', async () => {
		const { postMessage } = setup()
		const event = vi.fn()
		const change = beforeAccountChange(new AbortController().signal).then(event)
		await vi.waitFor(() => expect(postMessage).toHaveBeenCalledOnce())
		const [message, [port]] = postMessage.mock.calls[0]
		expect(message).toBe('getVersion')
		port.postMessage({ version: '3', rotating: true })
		await new Promise((resolve) => setTimeout(resolve, 10))
		expect(event).not.toHaveBeenCalled()
		port.postMessage({ rotating: false })
		port.close()
		await change
		expect(event).toHaveBeenCalledOnce()
	})
	it('does not wait indefinitely on a rotation or commit an abandoned change', async () => {
		for (const reason of ['abort', 'timeout']) {
			vi.useFakeTimers()
			const { postMessage } = setup()
			const controller = new AbortController()
			const change = beforeAccountChange(controller.signal)
			await vi.advanceTimersByTimeAsync(0)
			const port = postMessage.mock.calls[0][1][0]
			port.postMessage({ version: '3', rotating: true })
			await new Promise<void>((resolve) => port.on('close', resolve) && port.close())
			const rejected = expect(change).rejects.toMatchObject({
				name: reason === 'abort' ? 'AbortError' : 'NetworkError',
			})
			if (reason === 'abort') controller.abort()
			else await vi.advanceTimersByTimeAsync(16001)
			await rejected
			expect(vi.getTimerCount()).toBe(0)
			vi.useRealTimers()
		}
	})
	it('checks the active worker even while an update is waiting and accepts a legacy reply', async () => {
		const { sw, postMessage } = setup()
		const active = { ...sw.controller, state: 'activated' }
		Object.assign(sw, { controller: null })
		sw.getRegistration.mockResolvedValue({ active, waiting: { postMessage: vi.fn() } })
		postMessage.mockImplementation((message, [port]) => {
			expect(message).toBe('getVersion')
			port.postMessage({ version: 'v2.7.1-aster.81' })
			port.close()
		})
		await beforeAccountChange(new AbortController().signal)
		expect(postMessage).toHaveBeenCalledOnce()
	})
	it('blocks account changes if the active worker never acknowledges the check', async () => {
		vi.useFakeTimers()
		const { postMessage } = setup()
		postMessage.mockImplementation((_, [port]) => port.close())
		const pending = beforeAccountChange(new AbortController().signal)
		const rejected = expect(pending).rejects.toMatchObject({ name: 'NetworkError' })
		await vi.advanceTimersByTimeAsync(3001)
		await rejected
		expect(vi.getTimerCount()).toBe(0)
	})
	it('ignores a foreign script and never installs a worker from a sign-in request', async () => {
		const { sw, postMessage } = setup()
		sw.controller.scriptURL = 'https://other.invalid/sw.js'
		await beforeAccountChange(new AbortController().signal)
		expect(postMessage).not.toHaveBeenCalled()
		expect(sw.getRegistration).not.toHaveBeenCalled()
		Object.assign(sw, { controller: null })
		sw.getRegistration.mockResolvedValue(undefined)
		await resumeWorker()
		expect(sw.getRegistration).toHaveBeenCalledExactlyOnceWith('/')
	})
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
