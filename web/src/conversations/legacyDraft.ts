import type { Session } from '../core/session'
import type { Conversation } from '@sdk/types.gen'

// Version 2.7.1-aster.81 used a per-tab, per-API, per-identity draft key.
// Never enumerate sessionStorage or accept a prefix, a site alias, profile,
// grant, or an account-wide blank draft without a verifiable conversation.
type Owner = Pick<Session, 'signal' | 'user' | 'guest'>
const dismissed = new WeakMap<Owner, Set<string>>()
function valid(owner: Owner, id: string) {
	return (
		!owner.signal.aborted &&
		!owner.guest &&
		Number.isSafeInteger(owner.user.id) &&
		owner.user.id! > 0 &&
		/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(id)
	)
}
function read(owner: Owner, id: string): string | undefined {
	if (!valid(owner, id) || dismissed.get(owner)?.has(id)) return
	try {
		const candidates = new Set<string>()
		for (const origin of ['/api/v2', location.origin + '/api/v2']) {
			const key = 'tcy-ai-draft:' + JSON.stringify([origin, { id: owner.user.id, type: 1 }, id])
			const value = sessionStorage.getItem(key)
			if (value !== null) candidates.add(value)
		}
		if (candidates.size !== 1) return
		const [text] = candidates
		if (!text || text.length > 12000 || !text.trim() || text.includes('\0')) return
		return text
	} catch {
		return
	}
}
function numberOf(text?: string) {
	return text ? Array.from(text).length : 0
}
export function legacyCount(owner: Owner, id: string) {
	return numberOf(read(owner, id))
}
export function dismissLegacy(owner: Owner, id: string) {
	if (!valid(owner, id)) return
	let seen = dismissed.get(owner)
	if (!seen) {
		seen = new Set()
		dismissed.set(owner, seen)
		owner.signal.addEventListener('abort', () => dismissed.delete(owner), { once: true })
	}
	seen.add(id)
}
// Use a fresh GET on explicit intent. Never replace local edits or apply an
// old profile during navigation, in-flight permissions changes or logout.
export async function recoverText(
	owner: Owner,
	id: string,
	expected: number,
	check: () => Promise<Conversation>,
	idle: () => boolean,
) {
	if (!idle() || !expected) return
	const value = read(owner, id)
	if (!value || numberOf(value) !== expected) return
	const current = await check()
	if (
		!idle() ||
		current.id !== id ||
		current.compacting ||
		current.draft_attachments?.length ||
		(current.turns?.length &&
			!['completed', 'interrupted', 'failed', 'stopped'].includes(current.turns.at(-1)?.status ?? '')) ||
		value !== read(owner, id)
	)
		return
	return value
}
