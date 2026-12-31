import { afterEach, expect, it, vi } from 'vitest'
import type { Session } from '../core/session'
import { analyzeMeal } from './api'

const request = vi.hoisted(() => vi.fn())
vi.mock('@sdk/sdk.gen', () => ({ wellnessAnalyze: request }))
vi.mock('../core/session', () => ({ Failure: class Failure extends Error {} }))

const owner = () => ({ check: vi.fn(), client: {} }) as unknown as Session
const input = { revision: 3, model_binding: 'displayed-model', language: 'zh' } as const
const progress = { phase: 'estimating', processed: 2, total: 5 }

afterEach(() => request.mockReset())

it('follows progress with the same body and gives a new analysis a new key after completion', async () => {
	const actor = owner()
	const report = vi.fn()
	const signal = new AbortController().signal
	request.mockResolvedValueOnce({ data: progress }).mockResolvedValue({ data: { id: 8 } })
	await analyzeMeal(actor, 7, input, signal, report)
	expect(report).toHaveBeenCalledExactlyOnceWith(progress)
	const first = request.mock.calls[0][0]
	expect(first.body).toMatchObject({ ...input, follow: true })
	expect(request.mock.calls[1][0].body).toBe(first.body)
	await analyzeMeal(actor, 7, input, signal, report)
	expect(request.mock.calls[2][0].body.client_id).not.toBe(first.body.client_id)
})

it('stops polling when the page leaves and resumes the job only for the original session', async () => {
	const actor = owner()
	const oldPage = new AbortController()
	request.mockResolvedValueOnce({ data: progress }).mockResolvedValue({ data: { id: 8 } })
	await expect(analyzeMeal(actor, 7, input, oldPage.signal, () => oldPage.abort())).rejects.toMatchObject({
		name: 'AbortError',
	})
	expect(request).toHaveBeenCalledOnce()

	const nextPage = new AbortController().signal
	const nextInput = { ...input, language: 'en', model_binding: 'another-model' } as const
	await analyzeMeal(owner(), 7, nextInput, nextPage, vi.fn())
	expect(request.mock.calls[1][0].body).toMatchObject(nextInput)
	expect(request.mock.calls[1][0].body.client_id).not.toBe(request.mock.calls[0][0].body.client_id)
	await analyzeMeal(actor, 7, nextInput, nextPage, vi.fn())
	expect(request.mock.calls[2][0].body).toBe(request.mock.calls[0][0].body)
})
