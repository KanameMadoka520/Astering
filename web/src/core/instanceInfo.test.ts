import { QueryClient } from '@tanstack/svelte-query'
import { beforeEach, expect, it, vi } from 'vitest'
import type { Session } from './session'
import { instanceInfo, instanceQuery, supportsCreationReceipt } from './instanceInfo'

const request = vi.hoisted(() => vi.fn())
vi.mock('@sdk/sdk.gen', () => ({ info: request }))
beforeEach(() => request.mockReset())

function scope() {
	const controller = new AbortController()
	const session = {
		client: {},
		cache: new QueryClient(),
		signal: controller.signal,
		check: () => controller.signal.throwIfAborted(),
	} as unknown as Session
	return { controller, session }
}

it('shares one public metadata read across views only within the active session', async () => {
	const { session } = scope()
	const other = scope().session
	request.mockResolvedValueOnce({ data: { creation_receipt_paths: true, task_creation_receipts: true } })
	request.mockResolvedValueOnce({ data: {} })
	const reads = await Promise.all([
		session.cache.fetchQuery(instanceQuery(session)),
		supportsCreationReceipt(session, 'task_creation_receipts', false),
		supportsCreationReceipt(session, 'automation_creation_receipts', false),
		supportsCreationReceipt(other, 'task_creation_receipts', false),
	])
	expect(reads.slice(1)).toEqual([true, false, false])
	expect(request).toHaveBeenCalledTimes(2)
	expect(request.mock.calls[0]?.[0].client).toBe(session.client)
	expect(request.mock.calls[1]?.[0].client).toBe(other.client)
})

it('uses a fresh independent read for explicit retry even while pre-rollback /info is in flight', async () => {
	const { session } = scope()
	let release!: () => void
	request.mockImplementationOnce(
		() =>
			new Promise((resolve) => {
				release = () =>
					resolve({ data: { creation_receipt_paths: true, automation_creation_receipts: true } })
			}),
	)
	const earlier = instanceInfo(session)
	request.mockResolvedValueOnce({ data: { automation_creation_receipts: true } })
	const check = supportsCreationReceipt(session, 'automation_creation_receipts', true)
	release()
	expect(await check).toBe(false)
	expect(await earlier).toHaveProperty('automation_creation_receipts', true)
	expect(request).toHaveBeenCalledTimes(2)
	expect(request.mock.calls[1]?.[0]).toMatchObject({ signal: session.signal, cache: 'no-store' })
})

it.each([false, true])('rejects late replies from a session that was closed, fresh=%s', async (fresh) => {
	const { session, controller } = scope()
	request.mockResolvedValueOnce({ data: {} })
	const pending = instanceInfo(session, fresh)
	controller.abort()
	await expect(pending).rejects.toHaveProperty('name', 'AbortError')
})
