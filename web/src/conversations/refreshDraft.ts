import type { Session } from '../core/session'
import type { DraftTransfer } from '../core/chatGuard'
import { isConversationId } from './identifier'

// Text only. No chat ID, tool grant, model choice, attachment metadata or
// idempotency key is stored alongside the protected text.
type Owner = Pick<Session, 'signal' | 'guest' | 'tabDraftKey'>
const name = 'astering.arona.reload.v1'
const departure = 'astering.arona.departure.v1'
const lifetime = 180000
const encoder = new TextEncoder()
const encode = (a: Uint8Array) => btoa(Array.from(a, (n) => String.fromCharCode(n)).join(''))
const decode = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0))
const aad = (slot: string, url: string, expires: number) =>
	encoder.encode(JSON.stringify([slot, url, expires]))
function destination(url: URL) {
	if (
		url.pathname !== '/ai' ||
		url.hash ||
		url.searchParams.has('panel') ||
		url.searchParams.getAll('chat').length > 1
	)
		return
	const id = url.searchParams.get('chat') ?? ''
	if (!id || isConversationId(id)) return id
}
function eligible(value?: string): value is string {
	return !!value?.trim() && value.length <= 12000 && !value.includes('\0')
}
function remove(encoded: string, slot = name) {
	try {
		if (sessionStorage.getItem(slot) === encoded) sessionStorage.removeItem(slot)
	} catch {
		/* Expiry and reauthentication still apply. */
	}
}
async function seal(owner: Owner, slot: string, address: string, text: string) {
	const salt = crypto.getRandomValues(new Uint8Array(16))
	const iv = crypto.getRandomValues(new Uint8Array(12))
	const key = await owner.tabDraftKey(salt)
	if (!key || owner.signal.aborted) return
	const expires = Date.now() + lifetime
	const data = await crypto.subtle.encrypt(
		{ name: 'AES-GCM', iv, additionalData: aad(slot, address, expires) },
		key,
		encoder.encode(text),
	)
	return {
		expires,
		encoded: JSON.stringify([expires, encode(salt), encode(iv), encode(new Uint8Array(data))]),
	}
}

export function draftTransfer(
	owner: Owner,
	read: (id: string) => string | undefined,
	arm: (allowed?: () => boolean) => void,
): DraftTransfer {
	return (url) => {
		if (owner.guest || owner.signal.aborted || !globalThis.crypto?.subtle) return
		const id = destination(url)
		if (id === undefined || !eligible(read(id))) return
		const address = url.href
		return async (valid) => {
			const text = read(id)
			if (!eligible(text) || !valid()) return
			let encoded = ''
			try {
				const sealed = await seal(owner, name, address, text)
				if (!sealed) return
				const { expires } = sealed
				encoded = sealed.encoded
				const same = () =>
					!owner.signal.aborted && location.href === address && read(id) === text && Date.now() < expires
				if (!same() || !valid()) return
				sessionStorage.setItem(name, encoded)
				if (sessionStorage.getItem(name) !== encoded) return
				const clear = () => {
					window.clearTimeout(timer)
					owner.signal.removeEventListener('abort', clear)
					arm()
					remove(encoded)
				}
				const timer = window.setTimeout(clear, 15000)
				owner.signal.addEventListener('abort', clear, { once: true })
				arm(() => same() && valid())
				return clear
			} catch {
				if (encoded) remove(encoded)
			}
		}
	}
}

// Prepare in memory. An aborted navigation must leave no browser record.
// pagehide is synchronous, so an unfinished/old encryption is never flushed.
export function guardDeparture(
	owner: Owner,
	url: URL,
	id: string,
	text: string | undefined,
	current: () => boolean,
	ready: (state: boolean) => void,
) {
	if (
		owner.guest ||
		owner.signal.aborted ||
		!globalThis.crypto?.subtle ||
		destination(url) !== id ||
		!eligible(text)
	)
		return
	const address = url.href
	let sealed: Awaited<ReturnType<typeof seal>>
	let written: string | undefined
	let active = true
	let timer: number | undefined
	const same = () => active && !owner.signal.aborted && location.href === address && current()
	async function prepare(value: string) {
		const result = await seal(owner, departure, address, value).catch(() => undefined)
		if (!result || !same()) return
		sealed = result
		ready(true)
		timer = window.setTimeout(() => {
			if (same()) void prepare(value)
		}, lifetime / 2)
	}
	function save() {
		if (!sealed || !same() || Date.now() >= sealed.expires) return
		try {
			if (!sessionStorage.getItem(name)) {
				sessionStorage.setItem(departure, sealed.encoded)
				written = sealed.encoded
			}
		} catch {
			// Storage may be disabled. Never write plaintext or drop the unload guard.
		}
	}
	function discard() {
		if (!written) return
		remove(written, departure)
		written = undefined
	}
	function clear() {
		active = false
		window.clearTimeout(timer)
		window.removeEventListener('pagehide', save)
		window.removeEventListener('pageshow', discard)
		owner.signal.removeEventListener('abort', clear)
		discard()
		ready(false)
	}
	owner.signal.addEventListener('abort', clear, { once: true })
	window.addEventListener('pagehide', save)
	window.addEventListener('pageshow', discard)
	void prepare(text)
	return clear
}

async function read(owner: Owner, slot: string, address: string, raw: string) {
	try {
		if (owner.guest || owner.signal.aborted || raw.length > 65536) return
		const record = JSON.parse(raw)
		if (!Array.isArray(record) || record.length !== 4) return
		const [expires, salt, iv, data] = record
		const age = expires - Date.now()
		if (
			!Number.isSafeInteger(expires) ||
			age <= 0 ||
			age > lifetime ||
			typeof salt !== 'string' ||
			typeof iv !== 'string' ||
			typeof data !== 'string' ||
			salt.length !== 24 ||
			iv.length !== 16
		)
			return
		const key = await owner.tabDraftKey(decode(salt))
		if (!key) return
		const restored = await crypto.subtle.decrypt(
			{ name: 'AES-GCM', iv: decode(iv), additionalData: aad(slot, address, expires) },
			key,
			decode(data),
		)
		const text = new TextDecoder('utf-8', { fatal: true }).decode(restored)
		if (!owner.signal.aborted && Date.now() < expires && eligible(text)) return text
	} catch {
		/* No fallback to unverified or unencrypted drafts. */
	}
}

// Only called after login and authorization of the exact conversation.
export async function takeRefresh(owner: Owner, id: string) {
	try {
		const url = new URL(location.href)
		if (owner.guest || owner.signal.aborted || destination(url) !== id) return
		const explicit = sessionStorage.getItem(name)
		const raw = explicit || sessionStorage.getItem(departure)
		if (!raw) return
		sessionStorage.removeItem(name)
		sessionStorage.removeItem(departure)
		const [navigation] = performance.getEntriesByType('navigation') as PerformanceNavigationTiming[]
		if (navigation?.type !== 'reload') return
		const text = await read(owner, explicit ? name : departure, url.href, raw)
		if (location.href === url.href) return text
	} catch {
		// Browser storage is optional.
	}
}

// The user clicked Append from a different page. Only the plain /ai landing
// draft can precede this command. A project or conversation cannot be inferred.
export async function previousLanding(owner: Owner) {
	try {
		if (owner.guest || owner.signal.aborted || window.opener) return
		const raw = sessionStorage.getItem(departure)
		if (!raw) return
		const text = await read(owner, departure, new URL('/ai', location.href).href, raw)
		if (text && sessionStorage.getItem(departure) === raw)
			return { text, consume: () => remove(raw, departure) }
	} catch {
		// An unrelated or stale record never enters the composer.
	}
}
