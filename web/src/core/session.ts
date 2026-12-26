import { createClient } from '@sdk/client'
import * as api from '@sdk/sdk.gen'
import type { UserInfoBody, LoginWritable } from '@sdk/types.gen'
import { QueryClient } from '@tanstack/svelte-query'

export class Failure extends Error {
	constructor(
		readonly status: number,
		readonly code?: number,
	) {
		super('HTTP ' + status)
	}
}

const manage = { 'X-Astering-Account-Intent': 'manage' }
const baseUrl = location.origin + '/api/v2'
const transport = () => {
	const client = createClient({
		baseUrl,
		throwOnError: true,
		credentials: 'same-origin',
		redirect: 'error',
		cache: 'no-store',
	})
	client.interceptors.error.use((err, res) =>
		res ? new Failure(res.status, (err as { code?: number })?.code) : err,
	)
	return client
}
const anonymous = transport()
export const accounts = async () =>
	(await api.authAccountSessionsList({ client: anonymous, headers: manage })).data.accounts ?? []
export async function forget(session_id: string) {
	await api.authAccountSessionsForget({ client: anonymous, headers: manage, body: { session_id } })
}

// Serialize rotation of the shared HttpOnly refresh cookie across tabs.
function exclusive<T>(op: () => Promise<T>): Promise<T> {
	return navigator.locks ? navigator.locks.request('astering.session', op) : op()
}
function cancelled(): never {
	throw new DOMException('Session ended', 'AbortError')
}

// The payload is only a local stale-session guard. Authorization always comes from the API.
function keyOf(token?: string) {
	if (!token) throw new Failure(401)
	const claims = JSON.parse(atob(token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')))
	if (!claims.id || !claims.sid) throw new Failure(401)
	return String(claims.id) + '/' + claims.sid
}

export type SignIn =
	{ kind: 'resume' } | { kind: 'login'; body: LoginWritable } | { kind: 'switch'; session_id: string }
export async function signIn(request: SignIn, expired: () => void): Promise<Session> {
	return exclusive(async () => {
		const client = anonymous
		const result =
			request.kind === 'login'
				? await api.authLogin({ client, body: request.body })
				: request.kind === 'switch'
					? await api.authAccountSessionsSwitch({
							client,
							headers: manage,
							body: { session_id: request.session_id },
						})
					: await api.authRefreshToken({ client })
		if (!result.data.token) throw new Failure(401)
		const session = new Session(result.data.token, expired)
		try {
			const { data } = await api.userShow({ client: session.client })
			if (!data.id) throw new Failure(401)
			session.user = data
			return session
		} catch (e) {
			session.close()
			throw e
		}
	})
}

export class Session {
	user!: UserInfoBody
	readonly client = transport()
	readonly cache = new QueryClient({
		defaultOptions: { queries: { retry: false, staleTime: 8000, gcTime: 120000, networkMode: 'always' } },
	})
	private readonly controller = new AbortController()
	private renewing?: Promise<void>
	private token: string
	private readonly key: string
	readonly signal = this.controller.signal

	constructor(
		token: string,
		private expired: () => void,
	) {
		this.token = token
		this.key = keyOf(token)
		this.client.setConfig({
			fetch: async (req) => {
				if (!(req instanceof Request) || !req.url.startsWith(baseUrl + '/')) throw new Failure(400)
				this.check()
				const signal = AbortSignal.any([this.signal, req.signal])
				const original = this.token
				const send = async () => {
					this.check()
					const headers = new Headers(req.headers)
					headers.set('Authorization', 'Bearer ' + this.token)
					const res = await fetch(req, { signal, headers })
					this.check()
					return res
				}
				const result = await send()
				// Never resend an unsafe mutation or stream on a transport failure.
				if (result.status !== 401 || !this.user) return result
				if (original === this.token) await this.renew()
				if (req.method !== 'GET' && req.method !== 'HEAD') return result
				return send()
			},
		})
	}

	check() {
		if (this.signal.aborted) cancelled()
	}
	private renew() {
		return (this.renewing ??= exclusive(async () => {
			this.check()
			try {
				const { data } = await api.authRefreshToken({ client: anonymous, signal: this.signal })
				this.check()
				if (!data.token || keyOf(data.token) !== this.key) throw new Failure(401)
				this.token = data.token
			} catch (error) {
				if (error instanceof Failure && [400, 401, 403].includes(error.status)) {
					this.close()
					this.expired()
				}
				throw error
			}
		}).finally(() => (this.renewing = undefined)))
	}
	query<T>(queryKey: readonly unknown[], load: (s: AbortSignal) => Promise<T>, staleTime?: number) {
		this.check()
		return this.cache.fetchQuery({
			queryKey,
			queryFn: async ({ signal }) => {
				const result = await load(signal)
				this.check()
				return result
			},
			staleTime,
		})
	}
	async remember() {
		await api.authAccountSessionsRemember({ client: this.client, headers: manage })
	}
	async logout() {
		await api.authLogout({ client: this.client })
		this.close()
	}
	close() {
		this.controller.abort()
		this.token = ''
		this.cache.clear()
	}
}
