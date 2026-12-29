import type { AuthorizeRequestWritable, Provider } from '@sdk/types.gen'
import { route } from '../core/navigation.svelte'

export type Entry =
	| { kind: 'confirm' | 'reset' | 'remove'; token: string }
	| { kind: 'register'; invitation?: string }
	| { kind: 'recover' | 'invalid' | 'login' }
	| { kind: 'authorize'; body: AuthorizeRequestWritable }
	| { kind: 'openid'; provider: string; code: string; state: string }
	| { kind: 'openid-denied'; provider: string; state: string }

const keyPattern = /^[A-Za-z0-9_-]{1,128}$/
function single(params: URLSearchParams, name: string) {
	const values = params.getAll(name)
	return values.length === 1 ? values[0] : ''
}
function accountLink(url: URL): Entry | undefined {
	const fragment = new URLSearchParams(url.hash.slice(1))
	const fields = ['userEmailConfirm', 'userPasswordReset', 'accountDeletionConfirm', 'invite-link'] as const
	const links = fields.flatMap((name) =>
		[...fragment.getAll(name), ...url.searchParams.getAll(name)].map((raw) => ({ name, raw })),
	)
	if (links.length === 0) return
	const { name, raw } = links[0]
	if (links.length !== 1 || !/^[a-zA-Z0-9_-]{12,512}$/.test(raw)) return { kind: 'invalid' }
	if (name === 'invite-link')
		return /^\/register\/?$/.test(url.pathname) ? { kind: 'register', invitation: raw } : { kind: 'invalid' }
	return {
		kind: name === 'userEmailConfirm' ? 'confirm' : name === 'userPasswordReset' ? 'reset' : 'remove',
		token: raw,
	}
}

// Only the app's custom schemes and literal loopback hosts accepted by
// the server may receive a one-use code. Never forward a bearer token.
export function nativeTarget(raw: string) {
	if (!raw || raw.length > 4096 || /[\s#\\]/.test(raw)) return
	let url: URL
	try {
		url = new URL(raw)
	} catch {
		return
	}
	if (
		url.username ||
		url.password ||
		url.searchParams.has('state') ||
		url.searchParams.has('code') ||
		url.searchParams.has('error')
	)
		return
	if (/^(?:astering|vikunja)-[a-z0-9.+-]*:$/.test(url.protocol)) return url
	const host = /^http:\/\/(\[.*?\]|[^\/?#:]+)(?::\d+)?(?:[\/?]|$)/i.exec(raw)?.[1]?.toLowerCase()
	if (
		host &&
		host === url.hostname &&
		(host === 'localhost' || host === '[::1]' || /^127(?:\.\d{1,3}){3}$/.test(host))
	)
		return url
}
export function readEntry(url: URL): Entry | undefined {
	const path = url.pathname.replace(/\/$/, '')
	if (path.startsWith('/auth/openid/')) {
		const provider = path.slice('/auth/openid/'.length)
		const code = single(url.searchParams, 'code'),
			state = single(url.searchParams, 'state')
		if (!keyPattern.test(provider) || !state) return { kind: 'invalid' }
		if (url.searchParams.has('error'))
			return !url.searchParams.has('code') && single(url.searchParams, 'error') === 'access_denied'
				? { kind: 'openid-denied', provider, state }
				: { kind: 'invalid' }
		if (!code || code.length > 8192) return { kind: 'invalid' }
		return { kind: 'openid', provider, code, state }
	}
	const account = accountLink(url)
	if (account) return account
	if (path === '/register') return { kind: 'register' }
	if (path === '/get-password-reset') return { kind: 'recover' }
	if (path === '/password-reset') return { kind: 'login' }
	if (path === '/login') {
		if (!url.hash.startsWith('#redirect=')) return { kind: 'login' }
		let next = ''
		try {
			next = decodeURIComponent(url.hash.slice(10))
		} catch {
			return { kind: 'invalid' }
		}
		if (!next.startsWith('/oauth/authorize?')) return { kind: 'invalid' }
		return readEntry(new URL(next, url.origin))
	}
	if (path === '/oauth/authorize') {
		const query = url.searchParams
		const body: AuthorizeRequestWritable = {}
		for (const k of [
			'client_id',
			'code_challenge',
			'code_challenge_method',
			'redirect_uri',
			'response_type',
			'state',
		] as const) {
			if (query.getAll(k).length > 1) return { kind: 'invalid' }
			body[k] = single(query, k)
		}
		if (
			body.response_type !== 'code' ||
			!body.client_id ||
			body.client_id.length > 255 ||
			body.code_challenge_method !== 'S256' ||
			!/^([\w-]{43})$/.test(body.code_challenge || '') ||
			!nativeTarget(body.redirect_uri || '') ||
			(body.state?.length || 0) > 4096
		)
			return { kind: 'invalid' }
		return { kind: 'authorize', body }
	}
}
// takeEntry strips the entire initial URL. While the registration form is
// mounted a second invitation may arrive as a same-document fragment.
// Keep bare fragments invalid everywhere else, including a fresh homepage.
export function followEntry(url: URL, current?: Entry) {
	if (
		current?.kind === 'register' &&
		current.invitation &&
		url.pathname === '/' &&
		!url.search &&
		url.hash.startsWith('#invite-link=')
	) {
		const next = new URL(url)
		next.pathname = '/register'
		return readEntry(next)
	}
	return readEntry(url)
}

export function takeEntry() {
	const url = new URL(location.href)
	const entry = readEntry(url)
	if (entry) {
		const missingResetLink = entry.kind === 'login' && /^\/password-reset\/?$/.test(url.pathname)
		history.replaceState(null, '', missingResetLink ? '/login' : '/')
	}
	return entry
}

export function providerReturn(raw: string, origin: string) {
	if (!raw.startsWith('/') || raw.startsWith('//') || /[\s\\]/.test(raw)) return '/'
	const url = new URL(raw, origin)
	if (url.origin !== origin || url.username || url.password) return '/'
	if (url.pathname === '/oauth/authorize') {
		const authorization = readEntry(url)
		if (authorization?.kind !== 'authorize') return '/'
		return url.pathname + '?' + new URLSearchParams(authorization.body as Record<string, string>).toString()
	}
	// Only return to a named workspace view. Account callbacks, public pages
	// and guest invitations have their own flows outside of this router.
	const view = route(url).name
	if (view === 'missing' || view === 'home') return '/'
	for (const name of [...url.searchParams.keys()]) {
		const field = name.toLowerCase().replace(/[^a-z]/g, '')
		if (
			/^(?:code|state|nonce|auth|authorization|apikey|jwt|sig)$|(?:token|secret|password|credential|signature|proof|confirm)$/.test(
				field,
			)
		)
			url.searchParams.delete(name)
	}
	const anchor = /^#(?:comment-[1-9]\d*|compass-library)$/.test(url.hash) ? url.hash : ''
	return url.pathname + url.search + anchor
}

interface Pending {
	key: string
	nonce: string
	state: string
	expires: number
	factor: boolean
	target: string
}
const pendingKey = 'astering.openid.pending'
function random() {
	return Array.from(crypto.getRandomValues(new Uint8Array(32)), (v) => v.toString(16).padStart(2, '0')).join(
		'',
	)
}
export function begin(
	provider: Provider,
	factor: boolean,
	target: string,
	store: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> = sessionStorage,
) {
	const key = provider.key || ''
	if (!provider.client_id || !keyPattern.test(key)) throw new Error('Invalid provider')
	const url = new URL(provider.auth_url || '')
	if (url.protocol !== 'https:' || url.username || url.password || url.hash)
		throw new Error('Invalid authorization endpoint')
	const pending: Pending = {
		key,
		nonce: random(),
		state: random(),
		expires: Date.now() + 600000,
		factor,
		target: providerReturn(target, location.origin),
	}
	for (const [k, v] of Object.entries({
		client_id: provider.client_id,
		redirect_uri: location.origin + '/auth/openid/' + key,
		response_type: 'code',
		scope: provider.scope || 'openid profile email',
		state: pending.state,
		nonce: pending.nonce,
	}))
		url.searchParams.set(k, v)
	store.setItem(pendingKey, JSON.stringify(pending))
	return url.href
}
function consume(entry: { provider: string; state: string }, store: Pick<Storage, 'getItem' | 'removeItem'>) {
	const saved = store.getItem(pendingKey)
	if (!saved) return
	store.removeItem(pendingKey)
	let p: Pending
	try {
		p = JSON.parse(saved)
	} catch {
		return
	}
	if (
		!p ||
		p.key !== entry.provider ||
		!Number.isFinite(p.expires) ||
		p.expires <= Date.now() ||
		entry.state !== p.state ||
		!/^[0-9a-f]{64}$/.test(p.nonce) ||
		typeof p.target !== 'string'
	)
		return
	return { ...p, target: providerReturn(p.target, location.origin) }
}
export function receive(
	entry: Extract<Entry, { kind: 'openid' }>,
	store: Pick<Storage, 'getItem' | 'removeItem'> = sessionStorage,
) {
	const p = consume(entry, store)
	if (!p) return
	return {
		provider: p.key,
		body: { code: entry.code, redirect_url: location.origin + '/auth/openid/' + p.key, nonce: p.nonce },
		factor: !!p.factor,
		target: p.target,
	}
}
export function receiveDenial(
	entry: Extract<Entry, { kind: 'openid-denied' }>,
	store: Pick<Storage, 'getItem' | 'removeItem'> = sessionStorage,
) {
	const p = consume(entry, store)
	if (p) return { provider: p.key, factor: !!p.factor, target: p.target }
}
