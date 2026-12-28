import type { Session } from '../core/session'
import type { DraftTransfer } from '../core/chatGuard'
import { isConversationId } from './identifier'

// One explicit, in-tab reload. No draft autosave, ID in storage, tool grants,
// model choice, attachment metadata or idempotency key crosses the boundary.
type Owner = Pick<Session, 'signal' | 'guest' | 'tabDraftKey'>
const name = 'astering.arona.reload.v1'
const lifetime = 180000
const encoder = new TextEncoder()
const encode = (a: Uint8Array) => btoa(Array.from(a, (n) => String.fromCharCode(n)).join(''))
const decode = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0))
const aad = (url: string, expires: number) => encoder.encode(JSON.stringify([name, url, expires]))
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
function remove(encoded: string) {
	try {
		if (sessionStorage.getItem(name) === encoded) sessionStorage.removeItem(name)
	} catch {
		/* Expiry and reauthentication still apply. */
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
				const salt = crypto.getRandomValues(new Uint8Array(16))
				const iv = crypto.getRandomValues(new Uint8Array(12))
				const key = await owner.tabDraftKey(salt)
				if (!key) return
				const expires = Date.now() + lifetime
				const data = await crypto.subtle.encrypt(
					{ name: 'AES-GCM', iv, additionalData: aad(address, expires) },
					key,
					encoder.encode(text),
				)
				encoded = JSON.stringify([expires, encode(salt), encode(iv), encode(new Uint8Array(data))])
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

// Call only after the current login and selected conversation have been
// authorized. A copied URL, a fresh navigation or another session cannot resume.
export async function takeRefresh(owner: Owner, id: string) {
	try {
		const url = new URL(location.href)
		if (owner.guest || owner.signal.aborted || destination(url) !== id) return
		const raw = sessionStorage.getItem(name)
		if (!raw) return
		sessionStorage.removeItem(name)
		const [navigation] = performance.getEntriesByType('navigation') as PerformanceNavigationTiming[]
		if (navigation?.type !== 'reload' || raw.length > 65536) return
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
			{ name: 'AES-GCM', iv: decode(iv), additionalData: aad(url.href, expires) },
			key,
			decode(data),
		)
		const text = new TextDecoder('utf-8', { fatal: true }).decode(restored)
		if (!owner.signal.aborted && location.href === url.href && Date.now() < expires && eligible(text))
			return text
	} catch {
		/* No fallback to unverified or unencrypted drafts. */
	}
}
