import { expect, test, vi, beforeEach } from 'vitest'
import type { ChatTurn, Conversation } from '@sdk/types.gen'
import { Failure, type Session } from '../core/session'
import { deliver } from './steering-delivery'

const { post, read } = vi.hoisted(() => ({ post: vi.fn(), read: vi.fn() }))
vi.mock('@sdk/sdk.gen', () => ({ tcyAiConversationsSteer: post }))
vi.mock('./api', () => ({ record: () => ({ queryKey: ['chat'], queryFn: read }) }))
vi.mock('../core/session', () => ({
	Failure: class extends Error {
		constructor(public status: number) {
			super(String(status))
		}
	},
}))

const instruction = { turn_id: 't', request_id: 'req', message: 'sample' }
const active: ChatTurn = { id: 't', status: 'running' }
const ack = { ...active, steering: [instruction] }
const doc = (row: ChatTurn): Conversation => ({ id: 'c', turns: [row] })
function fixture() {
	let known = doc(active)
	const actor = new AbortController()
	const session = {
		signal: actor.signal,
		cache: {
			getQueryData: () => known,
			setQueryData: (_: unknown, update: (value: Conversation) => Conversation) => {
				known = update(known)
			},
		},
	} as unknown as Session
	return {
		send: () => deliver(session, 'c')(instruction, new AbortController().signal),
		actor,
		read: () => known,
		replace: (data: Conversation) => {
			known = data
		},
	}
}
beforeEach(() => {
	post.mockReset()
	read.mockReset()
})

test('a timeout after commit checks once without POSTing again', async () => {
	const view = fixture()
	post.mockRejectedValue(new DOMException('timeout', 'TimeoutError'))
	read.mockResolvedValue(doc(ack))
	await expect(view.send()).resolves.toBe('accepted')
	expect(post).toHaveBeenCalledTimes(1)
	expect(read).toHaveBeenCalledTimes(1)
	expect(view.read().turns?.[0].steering?.[0].message).toBe('sample')
})

test('revocation blocks retries and new reads before a protected model or tool can start', async () => {
	for (const status of [401, 403, 404]) {
		post.mockRejectedValue(new Failure(status))
		await expect(fixture().send()).resolves.toBe('lost_access')
	}
	expect(read).not.toHaveBeenCalled()
	post.mockRejectedValue(new TypeError())
	read.mockRejectedValue(new Failure(403))
	await expect(fixture().send()).resolves.toBe('lost_access')
})

test('a stale response may add a receipt but cannot revive a completed run or overwrite its output', async () => {
	const view = fixture()
	const latest = { ...active, status: 'completed' as const, result: { reply: 'last' } }
	view.replace(doc(latest))
	post.mockResolvedValue({ data: doc(ack) })
	await expect(view.send()).resolves.toBe('accepted')
	expect(view.read().turns?.[0]).toEqual({ ...latest, steering: ack.steering })
})

test('a different account, conversation, payload or turn cannot acknowledge the original instruction', async () => {
	const view = fixture()
	post.mockResolvedValue({ data: { ...doc(ack), id: 'other' } })
	read.mockResolvedValue(doc({ ...active, steering: [{ ...instruction, message: 'other' }] }))
	await expect(view.send()).resolves.toBe('unknown')
	read.mockResolvedValue(doc({ ...active, id: 'other' }))
	await expect(view.send()).resolves.toBe('refused')
	post.mockImplementation(() => {
		view.actor.abort()
		return Promise.resolve({ data: doc(ack) })
	})
	await expect(view.send()).resolves.toBe('lost_access')
	expect(view.read()).toEqual(doc(active))
})
