import { expect, test, vi } from 'vitest'
import type { ChatTurn } from '@sdk/types.gen'
import { Steering, withSteering, type Delivery, type Instruction } from './steering.svelte'
import { composition, clearComposition } from './composition.svelte'
import type { Session } from '../core/session'

function pending() {
	const sent: Instruction[] = []
	const signals: AbortSignal[] = []
	const acks: ((result: Awaited<ReturnType<Delivery>>) => void)[] = []
	const send: Delivery = (input, abort) =>
		new Promise((resolve) => {
			sent.push(input)
			signals.push(abort)
			acks.push(resolve)
		})
	return { sent, signals, acks, send }
}
const settle = async () => {
	await Promise.resolve()
	await Promise.resolve()
}

test('ordered delivery pauses on an uncertain receipt, retries the original scope exactly once', async () => {
	const queue = new Steering()
	const { send, sent, acks } = pending()
	expect(queue.enqueue('A', 'one', 'x', send)).toBe(true)
	expect(queue.enqueue('A', 'one', 'y', send)).toBe(true)
	expect(queue.enqueue('B', 'one', 'other', send)).toBe(false)
	expect(sent.map((x) => x.message)).toEqual(['x'])
	acks[0]('unknown')
	await settle()
	expect(queue.entries.map((r) => r.state)).toEqual(['unknown', 'queued'])
	queue.retry(sent[0].request_id, 'next')
	expect(sent).toHaveLength(1)
	queue.retry(sent[0].request_id, 'one')
	queue.retry(sent[0].request_id, 'one')
	expect(sent).toEqual([sent[0], sent[0]])
	acks[1]('accepted')
	await settle()
	expect(sent[2].message).toBe('y')
	acks[2]('accepted')
	await settle()
	expect(queue.entries).toEqual([])
})

test('receipts need this conversation, turn, request and message, independent of POST delivery', async () => {
	const queue = new Steering()
	const { send, sent, acks } = pending()
	queue.enqueue('A', 'one', 'x', send)
	queue.enqueue('A', 'one', 'y', send)
	acks[0]('unknown')
	await settle()
	const active: ChatTurn = { id: 'one', status: 'running', steering: [sent[0]] }
	queue.observe({ id: 'B', turns: [active] })
	queue.observe({ id: 'A', turns: [{ ...active, steering: [{ ...sent[0], message: 'bad' }] }] })
	queue.observe({ id: 'A', turns: [{ ...active, steering: [{ ...sent[0], request_id: 'other' }] }] })
	expect(sent).toHaveLength(1)
	queue.observe({ id: 'A', turns: [active] })
	expect(sent.map((x) => x.message)).toEqual(['x', 'y'])
	queue.observe({ id: 'A', turns: [{ ...active, steering: [...sent] }] })
	acks[1]('unknown')
	await settle()
	expect(queue.entries).toEqual([])
})

test('stopped turns cannot transfer an unconfirmed correction to a different round', async () => {
	const queue = new Steering()
	const { send, sent, acks } = pending()
	queue.enqueue('A', 'one', 'x', send)
	queue.enqueue('A', 'one', 'y', send)
	queue.observe({
		id: 'A',
		turns: [
			{ id: 'one', status: 'completed' },
			{ id: 'two', status: 'running' },
		],
	})
	acks[0]('unknown')
	await settle()
	expect(queue.entries.map((r) => r.state)).toEqual(['stopped', 'stopped'])
	queue.retry(sent[0].request_id, 'two')
	queue.retry(sent[0].request_id, 'one')
	expect(sent).toHaveLength(1)
	queue.remove(sent[0].request_id)
	expect(sent).toHaveLength(1)
	queue.dispose()
})

test('logout, deletion, stop and revoked rights cut off pending work under the original identity', async () => {
	for (const op of ['logout', 'delete', 'stop', 'revoked']) {
		const actor = new AbortController()
		const login = { signal: actor.signal } as Session
		const q = composition(login, 'A').queue
		const { send, sent, signals, acks } = pending()
		q.enqueue('A', 'one', 'x', send)
		q.enqueue('A', 'one', 'y', send)
		expect(composition(login, 'B').queue.entries).toEqual([])
		expect(composition(login, 'A').queue).toBe(q)
		if (op === 'logout') actor.abort()
		if (op === 'delete') clearComposition(login, 'A')
		if (op === 'stop') q.stop('one')
		acks[0](op === 'revoked' ? 'lost_access' : 'unknown')
		await settle()
		expect(sent).toHaveLength(1)
		if (op !== 'revoked') expect(signals[0].aborted).toBe(true)
		if (op === 'revoked') expect(q.entries.map((x) => x.state)).toEqual(['lost_access', 'lost_access'])
		else if (op === 'stop') expect(q.entries.map((x) => x.state)).toEqual(['stopped', 'stopped'])
		else expect(q.entries).toEqual([])
		q.dispose()
	}
})

test('older frames preserve applied status without replacing a newer answer', () => {
	const stale: ChatTurn = {
		id: 'one',
		status: 'running',
		steering: [{ request_id: 'r1', status: 'pending' }],
	}
	const recent: ChatTurn = {
		id: 'one',
		status: 'completed',
		result: { reply: 'later' },
		steering: [
			{ request_id: 'r1', status: 'applied' },
			{ request_id: 'r2', status: 'pending' },
		],
	}
	expect(withSteering(stale, recent).steering).toEqual(recent.steering)
	expect(withSteering(recent, stale)).toEqual(recent)
	expect(withSteering(stale, { ...recent, id: 'two' })).toBe(stale)
})

test('leaving a tab warns with unconfirmed work, never writes text to browser storage', async () => {
	const addEventListener = vi.fn(),
		removeEventListener = vi.fn(),
		setItem = vi.fn()
	vi.stubGlobal('window', { addEventListener, removeEventListener })
	vi.stubGlobal('sessionStorage', { setItem })
	try {
		const queue = new Steering()
		const { send, acks } = pending()
		queue.enqueue('A', 'one', 'sensitive', send)
		expect(addEventListener).toHaveBeenCalledWith('beforeunload', expect.any(Function))
		acks[0]('accepted')
		await settle()
		expect(removeEventListener).toHaveBeenCalledWith('beforeunload', addEventListener.mock.calls[0][1])
		expect(new Steering().entries).toEqual([])
		expect(setItem).not.toHaveBeenCalled()
	} finally {
		vi.unstubAllGlobals()
	}
})
test('a stream receipt frees the next correction without waiting for a stalled HTTP response', async () => {
	const queue = new Steering()
	const {send, sent, acks, signals} = pending()
	queue.enqueue('chat','turn','x',send)
	queue.enqueue('chat','turn','y',send)
	queue.observe({id:'chat', turns:[{id:'turn',status:'running',steering:[sent[0]]}]})
	expect(signals[0].aborted).toBe(true)
	acks[0]('lost_access')
	await settle()
	expect(sent.map(item=>item.message)).toEqual(['x','y'])
	acks[1]('accepted')
	await settle()
	expect(queue.entries).toEqual([])
})
