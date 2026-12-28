import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { sessionsList, sessionsDelete } from '@sdk/sdk.gen'

const origin = 'http://127.0.0.1:35791'
const credential = (sid: string, generation: number) =>
	`fixture.${btoa(JSON.stringify({ id: 8, sid, generation }))}.fixture`
const rejected = () => Response.json({ code: 11 }, { status: 401 })

describe('authenticated request renewal', () => {
	beforeEach(() => {
		vi.stubGlobal('location', { origin })
	})
	afterEach(() => {
		vi.unstubAllGlobals()
	})

	it('clears a copied profile marker when the signed-in account closes outside Arona', async () => {
		const { Session } = await import('./session')
		const removeItem = vi.fn()
		vi.stubGlobal('sessionStorage', { removeItem })
		const token = credential('copied-tab', 1)
		new Session(token, vi.fn(), 7).close()
		new Session(token, vi.fn()).close()
		expect(removeItem).not.toHaveBeenCalled()
		const active = new Session(token, vi.fn())
		active.user = { id: 8, username: 'fixture' }
		active.close()
		active.close()
		expect(removeItem).toHaveBeenCalledExactlyOnceWith('astering.arona.profile.v1')
	})

	it('coalesces concurrent JWT rejections and retries both reads with the rotated credential', async () => {
		const { Session } = await import('./session')
		const original = credential('same-session', 1)
		const replacement = credential('same-session', 2)
		let renewals = 0
		const observed: (string | null)[] = []
		vi.stubGlobal(
			'fetch',
			vi.fn(async (request: Request, options?: RequestInit) => {
				if (request.url.endsWith('/user/token/refresh')) {
					renewals++
					return Response.json({ token: replacement })
				}
				const auth = new Headers(options?.headers).get('authorization')
				observed.push(auth)
				return auth === 'Bearer ' + original ? rejected() : Response.json({ items: [] })
			}),
		)
		const session = new Session(original, vi.fn())
		session.user = { id: 8, username: 'fixture' }
		try {
			await Promise.all([sessionsList({ client: session.client }), sessionsList({ client: session.client })])
			expect(renewals).toBe(1)
			expect(observed).toEqual([
				'Bearer ' + original,
				'Bearer ' + original,
				'Bearer ' + replacement,
				'Bearer ' + replacement,
			])
		} finally {
			session.close()
		}
	})

	it('leaves other 401 responses on their original path and refuses to resend a mutation', async () => {
		const { Session } = await import('./session')
		const original = credential('same-session', 1)
		const replacement = credential('same-session', 2)
		const fetch = vi
			.fn()
			.mockResolvedValueOnce(Response.json({ code: 1002 }, { status: 401 }))
			.mockResolvedValueOnce(new Response('Access denied', { status: 401 }))
			.mockResolvedValueOnce(rejected())
			.mockResolvedValueOnce(Response.json({ token: replacement }))
		vi.stubGlobal('fetch', fetch)
		const session = new Session(original, vi.fn())
		session.user = { id: 8, username: 'fixture' }
		try {
			await expect(sessionsList({ client: session.client })).rejects.toMatchObject({
				status: 401,
				code: 1002,
			})
			await expect(sessionsList({ client: session.client })).rejects.toBeDefined()
			expect(fetch).toHaveBeenCalledTimes(2)
			await expect(
				sessionsDelete({ client: session.client, path: { session: 'other-session' } }),
			).rejects.toMatchObject({ status: 401, code: 11 })
			expect(fetch.mock.calls.map(([request]) => request.method)).toEqual(['GET', 'GET', 'DELETE', 'POST'])
		} finally {
			session.close()
		}
	})

	it('leaves an HTML 401 and an oversized JSON 401 to the SDK without renewal', async () => {
		const { Session } = await import('./session')
		const html = new Response('<html>Access denied</html>', {
			status: 401,
			headers: { 'Content-Type': 'text/html' },
		})
		const large = Response.json({ code: 11, detail: 'x'.repeat(5000) }, { status: 401 })
		const declared = Response.json({ code: 11 }, { status: 401, headers: { 'Content-Length': '5000' } })
		const htmlClone = vi.spyOn(html, 'clone')
		const declaredClone = vi.spyOn(declared, 'clone')
		const fetch = vi
			.fn()
			.mockResolvedValueOnce(html)
			.mockResolvedValueOnce(large)
			.mockResolvedValueOnce(declared)
		vi.stubGlobal('fetch', fetch)
		const session = new Session(credential('same-session', 1), vi.fn())
		session.user = { id: 8, username: 'fixture' }
		try {
			for (const response of [html, large, declared]) {
				await expect(sessionsList({ client: session.client })).rejects.toMatchObject({
					status: response.status,
				})
			}
			expect(htmlClone).not.toHaveBeenCalled()
			expect(declaredClone).not.toHaveBeenCalled()
			expect(fetch).toHaveBeenCalledTimes(3)
		} finally {
			session.close()
		}
	})

	it('checks the caller abort signal after classifying a bearer error', async () => {
		const { Session } = await import('./session')
		const caller = new AbortController()
		const body = new ReadableStream<Uint8Array>(
			{
				pull(controller) {
					caller.abort()
					controller.enqueue(new TextEncoder().encode('{"code":11}'))
					controller.close()
				},
			},
			{ highWaterMark: 0 },
		)
		const fetch = vi.fn().mockResolvedValue(
			new Response(body, {
				status: 401,
				headers: { 'Content-Type': 'application/json' },
			}),
		)
		vi.stubGlobal('fetch', fetch)
		const session = new Session(credential('same-session', 1), vi.fn())
		session.user = { id: 8, username: 'fixture' }
		try {
			await expect(sessionsList({ client: session.client, signal: caller.signal })).rejects.toMatchObject({
				name: 'AbortError',
			})
			expect(fetch).toHaveBeenCalledTimes(1)
		} finally {
			session.close()
		}
	})

	it('drops a renewal response after the previous session closed and preserves the caller abort signal', async () => {
		const { Session } = await import('./session')
		const original = credential('old-session', 1)
		const foreign = credential('foreign-session', 2)
		let releaseRenewal!: (response: Response) => void
		const renewal = new Promise<Response>((resolve) => {
			releaseRenewal = resolve
		})
		let reportRenewal!: () => void
		const reloading = new Promise<void>((resolve) => {
			reportRenewal = resolve
		})
		const fetch = vi.fn(async (request: Request) => {
			if (request.url.endsWith('/user/token/refresh')) {
				reportRenewal()
				return renewal
			}
			return rejected()
		})
		vi.stubGlobal('fetch', fetch)
		const session = new Session(original, vi.fn())
		session.user = { id: 8, username: 'fixture' }
		const caller = new AbortController()
		const pending = expect(
			sessionsList({ client: session.client, signal: caller.signal }),
		).rejects.toBeDefined()
		await reloading
		caller.abort()
		session.close()
		releaseRenewal(Response.json({ token: foreign }))
		await pending
		expect(fetch).toHaveBeenCalledTimes(2)
		expect(session.signal.aborted).toBe(true)
	})
})
