import { describe, expect, it, vi } from 'vitest'
import type { Session } from '../core/session'
import type { RecorderOptions } from './record'
import { LiveTurn } from './live'

async function stream(local = false) {
	const ws = {
		readyState: 1,
		bufferedAmount: 0,
		send: vi.fn<(msg: ArrayBuffer | string) => void>(),
		close: vi.fn(),
		onmessage: undefined as ((event: { data: string }) => void) | undefined,
	}
	const openLiveSpeech = vi.fn(async () => ws)
	const session = { openLiveSpeech } as unknown as Session
	const partial = vi.fn(),
		fault = vi.fn(),
		end = vi.fn()
	const speech = local
		? { engine: 'clear', rate: 16000 }
		: { id: 'shared-36', model: 'expected', commands: true, rate: 24000 }
	const controller = new AbortController()
	const stream = new LiveTurn(
		session,
		controller.signal,
		{ speech, mode: 'continuous', dictate: false } as RecorderOptions,
		partial,
		fault,
		end,
	)
	await Promise.resolve()
	const emit = (obj: unknown) => ws.onmessage!({ data: JSON.stringify(obj) })
	const send = (id: string, text: string, final = false) => emit({ type: 'transcript', id, text, final })
	const actions = () =>
		ws.send.mock.calls.flatMap(([body]) => (typeof body === 'string' ? [JSON.parse(body).action] : []))
	return { stream, openLiveSpeech, ws, partial, fault, emit, send, actions, controller }
}
describe('persistent command connection', () => {
	it.each([
		['authentication', 'authentication'],
		['connection', 'connection'],
		['provider', 'provider'],
		['rate_limited', 'busy'],
		['<b>upstream details</b>', 'offline'],
	])('maps %s without forwarding private text or accepting a late final', async (code, expected) => {
		const x = await stream()
		x.emit({ type: 'ready', sample_rate: 24000, model: 'expected' })
		x.stream.add(new ArrayBuffer(4800))
		x.send('1', '指令')
		x.emit({ type: 'error', code, text: 'private fixture text' })
		x.send('1', 'untrusted late final', true)
		expect(x.fault).toHaveBeenCalledExactlyOnceWith(expected)
		expect(x.partial).toHaveBeenCalledExactlyOnceWith('指令')
		expect(x.stream.open).toBe(false)
	})
	it.each([true, false])('commits two turns exactly once, local = %s', async (local) => {
		const { stream: turn, openLiveSpeech, emit, send, actions, partial, fault } = await stream(local)
		const pcm = new ArrayBuffer(4800)
		turn.add(pcm)
		const first = turn.finish()
		expect(actions()).toEqual([])
		emit({ type: 'ready', model: 'expected', turns: local, sample_rate: local ? 16000 : 24000 })
		expect(openLiveSpeech).toHaveBeenCalledWith(
			local
				? { action: 'control', site_engine: 'clear', turns: true }
				: { action: 'commands', connection_id: 'shared-36', navigation: true },
			expect.anything(),
		)
		expect(actions()).toEqual(['commit'])
		send('1', '打开')
		expect(partial).toHaveBeenCalledWith('打开')
		send('1', '打开日历', true)
		expect(await first).toEqual('打开日历')
		turn.add(pcm)
		send('1', '打开日历', true)
		const second = turn.finish()
		await vi.waitFor(() => expect(actions()).toEqual(['commit', 'commit']))
		send('2', '网盘', true)
		expect(await second).toEqual('网盘')
		expect(openLiveSpeech).toHaveBeenCalledOnce()
		expect(actions()).toEqual(['commit', 'commit'])
		turn.close()
		expect(actions()).toEqual(['commit', 'commit', 'stop'])
		expect(fault).not.toHaveBeenCalled()
	})
	it('refuses completion before a commit, and drops a cancelled request', async () => {
		const x = await stream()
		x.emit({ type: 'ready', sample_rate: 24000, model: 'expected' })
		x.stream.add(new ArrayBuffer(4800))
		x.send('1', '指令', true)
		expect(x.fault).toHaveBeenCalledExactlyOnceWith('offline')
		expect(x.stream.open).toBe(false)
		const y = await stream()
		y.emit({ type: 'ready', sample_rate: 24000, model: 'expected' })
		y.stream.add(new ArrayBuffer(4800))
		const result = y.stream.finish()
		y.controller.abort()
		y.send('1', '迟到的回应', true)
		y.stream.close()
		await expect(result).rejects.toThrow('Closed')
		expect(y.partial).not.toHaveBeenCalled()
	})
	it('does not send queued speech to a changed model or accept a stale site turn', async () => {
		const x = await stream()
		x.stream.add(new ArrayBuffer(4800))
		x.emit({ type: 'ready', sample_rate: 24000, model: 'other' })
		expect(x.ws.send).not.toHaveBeenCalled()
		expect(x.stream.open).toBe(false)
		const y = await stream(true)
		y.emit({ type: 'ready', sample_rate: 16000, turns: true })
		y.stream.add(new ArrayBuffer(3200))
		const text = y.stream.finish()
		y.send('2', '旧指令', true)
		await expect(text).rejects.toThrow()
		expect(y.stream.open).toBe(false)
	})
	it('paces buffered frames before committing a delayed socket', async () => {
		vi.useFakeTimers()
		try {
			const x = await stream()
			for (let n = 0; n < 65; n++) x.stream.add(new ArrayBuffer(4800))
			const result = x.stream.finish()
			x.emit({ type: 'ready', sample_rate: 24000, model: 'expected' })
			expect(x.ws.send).toHaveBeenCalledOnce()
			vi.advanceTimersByTime(3100)
			expect(x.actions()).toEqual([])
			vi.advanceTimersByTime(250)
			expect(x.actions()).toEqual(['commit'])
			x.send('1', '打开网盘', true)
			expect(await result).toEqual('打开网盘')
			x.stream.close()
		} finally {
			vi.useRealTimers()
		}
	})
	it('rejects undecodable replies and rotates only idle sockets', async () => {
		vi.useFakeTimers()
		try {
			const x = await stream()
			x.emit({ type: 'ready', sample_rate: 24000, model: 'expected' })
			x.stream.add(new ArrayBuffer(4800))
			const result = x.stream.finish()
			x.send('1', '第一条', true)
			await result
			vi.advanceTimersByTime(14900)
			x.stream.add(new ArrayBuffer(4800))
			vi.advanceTimersByTime(300)
			expect(x.stream.open).toBe(true)
			const next = x.stream.finish()
			x.send('2', '第二条', true)
			await next
			vi.advanceTimersByTime(15100)
			expect(x.stream.open).toBe(false)
			expect(x.actions()).toEqual(['commit', 'commit', 'stop'])
			expect(x.fault).not.toHaveBeenCalled()
			const y = await stream(true)
			y.emit({ type: 'ready', sample_rate: 16000 })
			expect(y.fault).toHaveBeenCalledOnce()
			expect(y.stream.open).toBe(false)
		} finally {
			vi.useRealTimers()
		}
	})
})
