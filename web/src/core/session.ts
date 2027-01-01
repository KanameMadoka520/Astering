import { observeErrors } from './diagnostics'
import { Transfers, resource } from './transfers'
import { CompletionFeedback } from '../notifications/feedback'
import { firstProfile } from './firstProfile'
import { clearChatProfiles } from './chatProfiles'
import { PendingNavigation } from './pendingNavigation'
import { beforeAccountChange, resumeWorker } from '../instruments/worker'
import { exclusive, loginNotice, watchLogin, type LoginGuard, type LoginNotice } from './accountChanges'
import { patchConflict } from './patchFailure'
import { retryAt } from './retry'
import { linkLifetime, watchGuest } from '../guest/lease'
import { shareWorkspace, workspaceChannel } from './workspaceChanges'
import { bindDevice, type NoteCommand } from '../native/bridge'
import { fromStore, writable } from 'svelte/store'
import { SiteConnection } from './siteConnection'
import { createClient } from '@sdk/client'
import { refreshCloud } from './cloudPreferences'
import * as api from '@sdk/sdk.gen'
import type { UserInfoBody, LoginWritable } from '@sdk/types.gen'
import { QueryClient } from '@tanstack/svelte-query'

export class Failure extends Error {
	constructor(
		readonly status: number,
		readonly code?: number,
		readonly detail?: string,
		readonly retryAt?: number,
		readonly patchConflict?: boolean,
	) {
		super('HTTP ' + status)
	}
}

const manage = { 'X-Astering-Account-Intent': 'manage' }
const baseUrl = location.origin + '/api/v2'
const maxRejectionSize = 4096

async function rejectedBearer(response: Response) {
	const type = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase()
	if (type !== 'application/json' && !type?.endsWith('+json')) return false
	const length = response.headers.get('content-length')
	if (length !== null && (!/^\d+$/.test(length) || Number(length) > maxRejectionSize)) return false
	const reader = response.clone().body?.getReader()
	if (!reader) return false
	try {
		const bytes = new Uint8Array(maxRejectionSize)
		let size = 0
		for (;;) {
			const chunk = await reader.read()
			if (chunk.done) return JSON.parse(new TextDecoder().decode(bytes.subarray(0, size)))?.code === 11
			if (size + chunk.value.byteLength > bytes.byteLength) return false
			bytes.set(chunk.value, size)
			size += chunk.value.byteLength
		}
	} catch {
		return false
	} finally {
		// The SDK still owns the original body. A tee branch cannot await its cancellation.
		void reader.cancel().catch(() => undefined)
		reader.releaseLock()
	}
}

const transport = () => {
	const client = createClient({
		baseUrl,
		throwOnError: true,
		credentials: 'same-origin',
		redirect: 'error',
		cache: 'no-store',
	})
	client.interceptors.error.use((err, res) => {
		if (!res) return err
		const body = err as { code?: number; detail?: string }
		return new Failure(
			res.status,
			body?.code,
			typeof body?.detail === 'string' ? body.detail : undefined,
			res.status === 429 || (res.status === 503 && res.headers.has('retry-after'))
				? retryAt(res.headers)
				: undefined,
			patchConflict(res.status, body),
		)
	})
	return client
}

type UploadProgress = (sent: number, total: number | undefined) => void

// XHR has transfer progress but follows redirects. Only use the known
// non-redirecting API paths. A guest must always omit personal cookies.
function taskUpload(req: Request) {
	return (
		req.method === 'POST' &&
		req.url.startsWith(baseUrl + '/tasks/') &&
		/^\/tasks\/[1-9]\d*\/attachments$/.test(req.url.slice(baseUrl.length))
	)
}
function conversationUpload(req: Request) {
	return (
		req.method === 'POST' &&
		req.url.startsWith(baseUrl + '/ai/conversations/') &&
		/^\/ai\/conversations\/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\/attachments$/.test(
			req.url.slice(baseUrl.length),
		)
	)
}
function validImageTag(req: Request) {
	const tag = req.headers.get('If-Match')
	return tag === null || (req.url.startsWith(baseUrl + '/projects/') && /^"[0-9a-f]{64}"$/i.test(tag))
}
function imageUpload(req: Request) {
	return (
		req.method === 'PUT' &&
		validImageTag(req) &&
		(req.url === baseUrl + '/user/settings/avatar' ||
			(req.url.startsWith(baseUrl + '/projects/') &&
				/^\/projects\/[1-9]\d*\/backgrounds\/upload$/.test(req.url.slice(baseUrl.length))))
	)
}
export function isUploadRequest(req: Request) {
	return (
		req.headers.get('content-type')?.startsWith('multipart/form-data; boundary=') === true &&
		(taskUpload(req) ||
			conversationUpload(req) ||
			(req.method === 'POST' &&
				(req.url === baseUrl + '/drive/files' || req.url === baseUrl + '/wellness/photo-uploads')) ||
			imageUpload(req))
	)
}
async function sendUpload(req: Request, signal: AbortSignal, token: string, progress: UploadProgress) {
	if (!isUploadRequest(req)) throw new Failure(400)
	signal.throwIfAborted()
	// Preserve the SDK's multipart encoding, field names and boundary.
	const body = await req.blob()
	// Firefox can read the multipart payload even when Request.body is unavailable.
	if (!body.size) throw new Failure(400)
	signal.throwIfAborted()
	const xhr = new XMLHttpRequest()
	const interrupt = () => xhr.abort()
	return new Promise<Response>((resolve, reject) => {
		xhr.open(req.method, req.url)
		xhr.responseType = 'blob'
		xhr.setRequestHeader('Content-Type', req.headers.get('content-type')!)
		xhr.setRequestHeader('Authorization', 'Bearer ' + token)
		if (req.url === baseUrl + '/drive/files') {
			const target = req.headers.get('X-Astering-Drive-Destination')
			if (target === 'temporary' || target === 'compass') {
				xhr.setRequestHeader('X-Astering-Drive-Destination', target)
			}
		}
		if (imageUpload(req)) {
			const mode = req.headers.get('X-Vikunja-Image-Mode')
			const tag = req.headers.get('If-Match')
			if (tag) xhr.setRequestHeader('If-Match', tag)
			if (mode === 'original' || mode === 'webp') xhr.setRequestHeader('X-Vikunja-Image-Mode', mode)
		}
		xhr.upload.onprogress = ({ loaded, total, lengthComputable }) => {
			if (!signal.aborted) progress(loaded, lengthComputable ? total : undefined)
		}
		xhr.onerror = xhr.ontimeout = () => reject(new TypeError('Upload transport failed'))
		xhr.onabort = () => reject(new DOMException('Upload cancelled', 'AbortError'))
		xhr.onload = () => {
			if (xhr.responseURL !== req.url || xhr.status < 200 || xhr.status > 599) {
				reject(new TypeError('Unexpected upload response'))
				return
			}
			const type = xhr.getResponseHeader('Content-Type') ?? 'application/octet-stream'
			resolve(
				new Response([204, 205, 304].includes(xhr.status) ? null : xhr.response, {
					status: xhr.status,
					headers: { 'Content-Type': type },
				}),
			)
		}
		signal.addEventListener('abort', interrupt, { once: true })
		xhr.send(body)
	}).finally(() => signal.removeEventListener('abort', interrupt))
}

export const anonymous = transport()
// A resume rotates an HttpOnly credential. Let the same-origin worker
// finish receiving those headers if the document goes away mid-request.
async function refreshBrowserSession(signal?: AbortSignal) {
	await resumeWorker(signal)
	signal?.throwIfAborted()
	return api.authRefreshToken({
		client: anonymous,
		headers: { 'X-Astering-Session': 'renew' },
		signal,
	})
}
export const accounts = async (signal?: AbortSignal) =>
	(await api.authAccountSessionsList({ client: anonymous, headers: manage, signal })).data.accounts ?? []

function changeBrowserAccount<T>(op: () => Promise<T>, signal: AbortSignal) {
	const unchanged = watchLogin()
	return exclusive(async () => {
		await beforeAccountChange(signal)
		signal.throwIfAborted()
		if (!unchanged()) cancelled()
		return op()
	}, signal)
}

export async function forget(session_id: string, signal: AbortSignal) {
	await changeBrowserAccount(
		() => api.authAccountSessionsForget({ client: anonymous, headers: manage, body: { session_id }, signal }),
		signal,
	)
}

const clearBrowser = (signal: AbortSignal) =>
	api.authAccountSessionsClear({
		client: anonymous,
		headers: manage,
		signal: AbortSignal.any([signal, AbortSignal.timeout(12000)]),
	})
export function retryClearBrowser(signal: AbortSignal) {
	return changeBrowserAccount(() => clearBrowser(signal), signal)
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
	| {
			kind: 'openid'
			provider: string
			body: { code: string; redirect_url: string; nonce: string; totp_passcode?: string }
	  }
	| { kind: 'resume' }
	| { kind: 'login'; body: LoginWritable }
	| { kind: 'switch'; session_id: string }
export async function signIn(
	request: SignIn,
	expired: (guard?: LoginGuard, notice?: LoginNotice) => void,
	signal: AbortSignal,
): Promise<Session> {
	const lock = request.kind === 'resume' ? exclusive : changeBrowserAccount
	return lock(async () => {
		const unchanged = watchLogin()
		const options = { client: anonymous, signal }
		const result =
			request.kind === 'openid'
				? await api.authOpenidCallback({
						...options,
						body: request.body,
						path: { provider: request.provider },
					})
				: request.kind === 'login'
					? await api.authLogin({ ...options, body: request.body })
					: request.kind === 'switch'
						? await api.authAccountSessionsSwitch({
								...options,
								headers: manage,
								body: { session_id: request.session_id },
							})
						: await refreshBrowserSession(signal)
		if (!result.data.token) throw new Failure(401)
		const session = new Session(result.data.token, expired, undefined, {
			unchanged,
			resume: request.kind === 'resume',
		})
		try {
			const { data } = await api.userShow({ client: session.client, signal })
			if (!data.id) throw new Failure(401)
			session.user = data
			return session
		} catch (e) {
			session.close()
			throw e
		}
	}, signal)
}

export async function visit(share: string, password: string, signal: AbortSignal, expired: () => void) {
	const { data } = await api.authLinkShare({
		client: anonymous,
		path: { share },
		body: { password },
		credentials: 'omit',
		signal,
	})
	if (!data.token || !data.project_id || !data.id) throw new Failure(401)
	const session = new Session(data.token, expired, data.project_id)
	try {
		const profile = await api.userShow({ client: session.client, signal })
		if (profile.data.id !== -data.id) throw new Failure(401)
		session.user = profile.data
		session.keepGuestAlive(data.id, share)
		return session
	} catch (error) {
		session.close()
		throw error
	}
}

export class Session {
	private readonly profile = fromStore(writable<UserInfoBody>())
	get user(): UserInfoBody {
		return this.profile.current
	}
	set user(value: UserInfoBody) {
		this.check()
		if (!this.guest && !this.key.startsWith(String(value.id) + '/')) throw new Failure(403)
		if (this.profile.current?.id !== undefined && this.profile.current.id !== value.id) throw new Failure(403)
		this.profile.current = value
	}
	matchesLegacy(value: string) {
		try {
			return !this.guest && !this.signal.aborted && this.key === keyOf(value)
		} catch {
			return false
		}
	}
	isCurrentSession(sid: string) {
		return !this.guest && !this.signal.aborted && !!sid && this.key === String(this.user?.id) + '/' + sid
	}
	readonly transfers = new Transfers()
	readonly feedback = new CompletionFeedback()
	readonly navigation = new PendingNavigation()
	readonly client = transport()
	readonly cache = new QueryClient({
		defaultOptions: { queries: { retry: false, staleTime: 8000, gcTime: 120000, networkMode: 'always' } },
	})
	private device?: ReturnType<typeof bindDevice>
	private readonly linked = fromStore(writable(false))
	private readonly changes = fromStore(writable(0))
	private readonly directoryChecks = fromStore(writable(0))
	private readonly inboxRequests = fromStore(writable(0))
	readonly noteChanges = new EventTarget()
	private subscribe?: () => void
	private announce?: ReturnType<typeof shareWorkspace>
	// The storage namespace must not reveal a usable broadcast channel.
	async conversationScope() {
		this.check()
		if (this.guest || !globalThis.crypto?.subtle) return
		const key = await workspaceChannel('conversation/' + this.key)
		this.check()
		return key.slice('astering.workspace.'.length)
	}
	async notebookChannel() {
		this.check()
		if (this.guest || !globalThis.crypto?.subtle) return
		const name = await workspaceChannel('notes/' + this.key)
		this.check()
		return name
	}
	// A tab can recognise an unresolved write without persisting an account,
	// session ID, resource ID or user-entered text. Rotation preserves the SID.
	async reviewMarker(action: string) {
		this.check()
		if (this.guest || !globalThis.crypto?.subtle) return
		const name = await workspaceChannel('review/' + this.key + '/' + action)
		this.check()
		return 'astering.review.v1.' + name.slice('astering.workspace.'.length)
	}
	// This key is independent of the persisted profile scope and broadcast
	// channel. A new login, even to the same account, cannot resume the draft.
	async tabDraftKey(salt: Uint8Array<ArrayBuffer>) {
		this.check()
		if (this.guest || !globalThis.crypto?.subtle) return
		const encode = new TextEncoder()
		const source = await crypto.subtle.importKey('raw', encode.encode(this.key), 'HKDF', false, ['deriveKey'])
		const key = await crypto.subtle.deriveKey(
			{ name: 'HKDF', salt, hash: 'SHA-256', info: encode.encode('astering.tab-draft.v1') },
			source,
			{ name: 'AES-GCM', length: 256 },
			false,
			['encrypt', 'decrypt'],
		)
		this.check()
		return key
	}
	// Indirect changes (for example an agent run) do not have a task URL.
	workspaceChanged(scope?: 'wellness') {
		if (!this.signal.aborted) this.announce?.(scope)
	}
	get realtime() {
		return this.linked.current
	}
	get connectionChanges() {
		return this.changes.current
	}
	get connectionCatalogueChecks() {
		return this.directoryChecks.current
	}
	get deviceSid() {
		return this.device?.sid
	}
	get deviceInboxRequests() {
		return this.inboxRequests.current
	}
	async startDeviceNote(command: NoteCommand, signal: AbortSignal) {
		this.check()
		if (!this.device || this.guest) throw new Failure(403)
		return this.device.record(command, signal)
	}

	connectDevice(go: (url: string) => void) {
		this.check()
		if (this.guest || !this.user.id || this.device) return
		const user = this.user.id
		this.announce ??= shareWorkspace(this.key, this.signal, this.cache, this.site)
		const start = window.setTimeout(() => {
			void import('./events')
				.then(({ observeChanges }) => {
					this.subscribe = observeChanges({
						site: this.site,
						user,
						cache: this.cache,
						signal: this.signal,
						token: () => this.token,
						online: (value) => {
							this.linked.current = value
						},
						changed: () => {
							this.changes.current++
						},
						preferences: () => refreshCloud(this),
						notebook: (members) => this.noteChanges.dispatchEvent(new Event(members ? 'members' : 'content')),
						checkDirectory: () => {
							this.directoryChecks.current++
						},
					})
				})
				.catch(() => {
					/* The existing HTTP polling fallback remains available. */
				})
		}, 600)
		this.signal.addEventListener('abort', () => clearTimeout(start), { once: true })
		this.device = bindDevice(
			baseUrl,
			this.user.id,
			this.signal,
			this.cache,
			(path) => {
				if (this.signal.aborted) return
				if (path === '/notifications') this.inboxRequests.current++
				else go(path)
			},
			() => this.token,
			(next) => {
				this.check()
				this.token = next
				this.subscribe?.()
			},
		)
	}
	private readonly controller = new AbortController()
	private renewing?: Promise<void>
	private token: string
	private readonly key: string
	readonly signal = this.controller.signal
	readonly site = new SiteConnection(this.signal)

	private reporting?: AbortController
	private diagnostics(enabled: boolean) {
		if (!enabled) {
			this.reporting?.abort()
			this.reporting = undefined
			return
		}
		if (this.reporting || this.guest || this.signal.aborted) return
		this.reporting = new AbortController()
		const signal = AbortSignal.any([this.reporting.signal, this.signal])
		observeErrors(signal, async (kind) => {
			if (!this.user || signal.aborted) return
			// Never renew a credential or retry a mutation to send diagnostics.
			await fetch(baseUrl + '/diagnostics/browser', {
				method: 'POST',
				credentials: 'omit',
				mode: 'same-origin',
				referrerPolicy: 'no-referrer',
				redirect: 'error',
				cache: 'no-store',
				signal: AbortSignal.any([signal, AbortSignal.timeout(3500)]),
				headers: { Authorization: 'Bearer ' + this.token, 'Content-Type': 'application/json' },
				body: JSON.stringify({ kind }),
			})
		})
	}

	constructor(
		token: string,
		private expired: (guard?: LoginGuard, notice?: LoginNotice) => void,
		readonly guest?: number,
		bootstrap?: { unchanged: LoginGuard; resume: boolean },
	) {
		this.token = token
		this.key = guest ? 'guest' : keyOf(token)
		this.navigation.watch(this.cache, this.signal)
		if (guest)
			this.client.interceptors.error.use((error) => {
				// A revoked share can fail on any request, including in an already open drawer.
				if (error instanceof Failure && error.code === 13003 && !this.signal.aborted) {
					this.close()
					this.expired()
				}
				return error
			})
		this.client.setConfig({
			fetch: async (req) => {
				if (!(req instanceof Request) || !req.url.startsWith(baseUrl + '/')) throw new Failure(400)
				this.check()
				const signal = AbortSignal.any([this.signal, req.signal])
				const original = this.token
				const send = async () => {
					if (req.method === 'GET' && this.navigation.wait && !(await this.navigation.wait))
						throw new DOMException('Document replaced', 'AbortError')
					this.check()
					signal.throwIfAborted()
					const headers = new Headers(req.headers)
					headers.set('Authorization', 'Bearer ' + this.token)
					const read = async () => {
						const epoch = this.site.epoch
						try {
							const response = await fetch(req, {
								signal,
								headers,
								credentials: this.guest ? 'omit' : req.credentials,
							})
							if (req.method === 'GET' && !signal.aborted && original === this.token)
								this.site.received(epoch, response)
							return response
						} catch (error) {
							if (req.method === 'GET' && !signal.aborted && original === this.token)
								this.site.failed(epoch, error)
							throw error
						}
					}
					const label =
						!this.guest && this.user && req.method === 'GET'
							? resource(req.url.slice(baseUrl.length + 1))
							: undefined
					const guard = bootstrap
					bootstrap = undefined
					const res =
						guard && !this.guest && !this.user && req.method === 'GET' && req.url === baseUrl + '/user'
							? await firstProfile(
									read,
									signal,
									() =>
										original === this.token &&
										guard.unchanged(guard.resume ? (value) => this.matchesLegacy(value) : undefined),
								)
							: label
								? await this.transfers.track(label, signal, read)
								: await read()
					this.check()
					if (!this.guest && req.method === 'GET' && req.url === baseUrl + '/user' && res.ok)
						this.diagnostics(res.headers.get('x-astering-report-errors') === '1')
					return res
				}
				const result = await send()
				if (result.ok && !['GET', 'HEAD'].includes(req.method)) this.announce?.(req)
				// Never resend an unsafe mutation or stream on a transport failure.
				if (result.status !== 401 || !this.user) return result
				const rejected = this.guest || (await rejectedBearer(result))
				signal.throwIfAborted()
				if (!rejected) return result
				if (original === this.token) await this.renew()
				if (req.method !== 'GET' && req.method !== 'HEAD') return result
				return send()
			},
		})
	}

	// Used as the generated SDK's per-request fetch override. The caller never
	// receives an authenticated Request. Even a refreshed 401 is not replayed.
	upload(progress: UploadProgress): typeof fetch {
		return async (req) => {
			if (!(req instanceof Request)) throw new Failure(400)
			this.check()
			const signal = AbortSignal.any([this.signal, req.signal])
			const original = this.token
			if (this.guest) {
				if (!isUploadRequest(req) || !taskUpload(req)) throw new Failure(403)
				const headers = new Headers(req.headers)
				headers.set('Authorization', 'Bearer ' + original)
				const response = await fetch(req, { signal, headers, credentials: 'omit', redirect: 'error' })
				signal.throwIfAborted()
				if (response.status === 401) await this.renew()
				return response
			}
			const response = await sendUpload(req, signal, original, progress)
			signal.throwIfAborted()
			if (response.ok) this.announce?.(req)
			if (response.status === 401 && this.user && original === this.token) await this.renew()
			signal.throwIfAborted()
			return response
		}
	}

	// The token travels only in the first frame of our fixed-origin socket.
	// Only these two methods construct the signed first frame. No URL,
	// authorization header or token can be supplied by a recording callback.
	openLiveNote(start: Record<string, unknown>, cancel: AbortSignal): Promise<WebSocket> {
		const first = Object.fromEntries(
			[
				'note_id',
				'connection_id',
				'connection_version',
				'offset_ms',
				'language',
				'recording_id',
				'recording_started_at',
				'recording_offset_ms',
				'timezone',
				'append_to_article',
			].map((key) => [key, start[key]]),
		)
		return this.openSpeechSocket('notes', { ...first, action: 'start' }, cancel)
	}

	openLiveSpeech(
		start: {
			action: 'start' | 'dictate' | 'commands' | 'control'
			connection_id?: string
			connection_version?: string
			follow_default?: boolean
			site_engine?: 'balanced' | 'clear'
			navigation?: boolean
			turns?: boolean
		},
		cancel: AbortSignal,
	): Promise<WebSocket> {
		const { action, connection_id, connection_version, follow_default, site_engine, navigation, turns } =
			start
		if (
			(action === 'control' && (!site_engine || connection_id)) ||
			(action !== 'control' && (site_engine || !connection_id))
		) {
			throw new Failure(400)
		}
		return this.openSpeechSocket(
			'assistant',
			{ action, connection_id, connection_version, follow_default, site_engine, navigation, turns },
			cancel,
		)
	}

	private async openSpeechSocket(
		kind: 'notes' | 'assistant',
		first: Record<string, unknown>,
		cancel: AbortSignal,
	) {
		const signal = AbortSignal.any([this.signal, cancel])
		signal.throwIfAborted()
		const claims = JSON.parse(atob(this.token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')))
		const lead = kind === 'notes' ? 540000 : 240000
		if (!Number.isFinite(claims.exp) || claims.exp * 1000 <= Date.now() + lead) await this.renew()
		signal.throwIfAborted()
		const url = new URL(baseUrl + (kind === 'notes' ? '/notes/live' : '/ai/speech/live'))
		url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:'
		const socket = new WebSocket(url)
		const close = () => socket.close()
		const release = () => signal.removeEventListener('abort', close)
		socket.addEventListener('close', release, { once: true })
		signal.addEventListener('abort', close, { once: true })
		socket.addEventListener(
			'open',
			() => {
				if (signal.aborted) return close()
				try {
					socket.send(JSON.stringify({ ...first, token: this.token }))
				} catch {
					close()
				}
			},
			{ once: true },
		)
		return socket
	}

	check() {
		if (this.signal.aborted) cancelled()
	}
	private guestLease = false
	keepGuestAlive(shareID: number, hash: string) {
		this.check()
		const project = this.guest
		if (!project || this.guestLease || this.user.id !== -shareID) throw new Failure(401)
		const life = (token: string) => linkLifetime(token, project, shareID, hash)
		const duration = life(this.token)
		if (!duration) throw new Failure(401)
		this.guestLease = true
		watchGuest(
			this.signal,
			duration,
			async () => {
				try {
					// Don't route through this.client. Its reactive 401 handler must not
					// attempt cookie login, retry a mutation or recursively refresh.
					const { data } = await api.tokenRenew({
						client: anonymous,
						credentials: 'omit',
						signal: AbortSignal.any([this.signal, AbortSignal.timeout(20000)]),
						headers: { Authorization: 'Bearer ' + this.token },
					})
					this.check()
					const ttl = data.token && life(data.token)
					if (!ttl || !data.token) return 0
					this.token = data.token
					return ttl
				} catch (error) {
					if (error instanceof Failure && [400, 401, 403, 404].includes(error.status)) return 0
					throw error
				}
			},
			() => {
				this.close()
				this.expired()
			},
			this.site,
		)
	}
	private renew() {
		if (this.guest) {
			this.close()
			this.expired()
			throw new Failure(401)
		}
		return (this.renewing ??= exclusive(async () => {
			this.check()
			const unchanged = watchLogin()
			try {
				if (this.device) {
					try {
						await this.device.refresh()
						this.check()
						return
					} catch (cause) {
						this.check()
						const reason = cause instanceof Error ? cause.message : ''
						if (['authentication', 'unauthorized', 'session_changed'].includes(reason)) throw new Failure(401)
						if (reason === 'rate_limited') throw new Failure(429)
						throw new Failure(503)
					}
				}
				const { data } = await refreshBrowserSession(this.signal)
				this.check()
				if (!data.token || keyOf(data.token) !== this.key) throw new Failure(401)
				this.token = data.token
				this.subscribe?.()
			} catch (error) {
				if (
					!this.signal.aborted &&
					error instanceof Failure &&
					([400, 401, 403].includes(error.status) || loginNotice(error))
				) {
					const notice = loginNotice(error)
					this.expired(notice ? unchanged : undefined, notice)
					this.close()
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
	// Refresh outside the lock. The normal client can itself acquire this lock
	// on a 401, so changes to the shared cookie use a single explicit bearer.
	private async deviceChange<T>(run: (headers: { Authorization: string }) => Promise<T>) {
		this.check()
		if (this.guest) throw new Failure(403)
		const claims = JSON.parse(atob(this.token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')))
		if (!Number.isFinite(claims.exp) || claims.exp * 1000 <= Date.now() + 10000) await this.renew()
		return changeBrowserAccount(() => {
			this.check()
			return run({ Authorization: 'Bearer ' + this.token })
		}, this.signal)
	}
	async remember() {
		await this.deviceChange(async (headers) => {
			await api.authAccountSessionsRemember({
				client: anonymous,
				headers: { ...headers, ...manage },
				signal: this.signal,
			})
			this.check()
		})
	}
	// The device account list can omit the current login. Sign this one out
	// first, then revoke remembered sessions under the same cross-tab lock.
	async logoutBrowser() {
		return this.deviceChange(async (headers) => {
			await api.authLogout({ client: anonymous, headers, signal: this.signal })
			this.check()
			try {
				await clearBrowser(this.signal)
				this.check()
				return { partial: false }
			} catch (error) {
				this.check()
				return { partial: true, error }
			} finally {
				this.close()
			}
		})
	}
	async logout() {
		if (this.guest) return this.close()
		await this.deviceChange(async (headers) => {
			await api.authLogout({ client: anonymous, headers, signal: this.signal })
			this.check()
			this.close()
		})
	}
	close() {
		// A duplicated tab may own a copy of the previous profile marker
		// without ever mounting Arona. Drop it when that login ends. A
		// guest visit or a failed bootstrap has no established owner.
		if (!this.signal.aborted && !this.guest && this.profile.current?.id) clearChatProfiles()
		this.controller.abort()
		this.feedback.clear()
		this.device = undefined
		this.subscribe = undefined
		this.announce = undefined
		this.token = ''
		this.cache.clear()
	}
}
