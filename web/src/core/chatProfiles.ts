import type { Session } from './session'

const storageKey = 'astering.arona.profile.v1'
export type ChatProfile = false | { id: string; revision: number }
type Entry = { owner: string; unknown: boolean; chats: Record<string, ChatProfile> }

const empty = (owner: string, unknown = false): Entry => ({ owner, unknown, chats: Object.create(null) })

function write(entry: Entry) {
	sessionStorage.setItem(storageKey, JSON.stringify(entry))
}

function read(owner: string): Entry {
	try {
		const raw = sessionStorage.getItem(storageKey)
		if (raw) {
			const value = JSON.parse(raw)
			if (typeof value?.owner !== 'string') return empty(owner, true)
			if (value.owner === owner) {
				if (
					typeof value.unknown === 'boolean' &&
					value.chats &&
					typeof value.chats === 'object' &&
					!Array.isArray(value.chats)
				)
					return value
				return empty(owner, true)
			}
		}
		const entry = empty(owner)
		// Reserve space for the smaller fail-closed record before applying a choice.
		write(entry)
		return entry
	} catch {
		return empty(owner, true)
	}
}

export function clearChatProfiles() {
	try {
		sessionStorage.removeItem(storageKey)
	} catch {
		// Storage is optional.
	}
}

const scopes = new WeakMap<Session, Promise<string | undefined>>()
function scope(session: Session) {
	let current = scopes.get(session)
	if (!current) {
		current = session.conversationScope().catch(() => undefined)
		scopes.set(session, current)
	}
	return current
}

const validChat = (id: string) => /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(id)
const validProfile = (id: unknown): id is string =>
	typeof id === 'string' && /^(?:ask|plan|assist|batch|custom-[A-Za-z0-9_-]{1,72})$/.test(id)

export async function savedChatProfile(session: Session, chat: string): Promise<ChatProfile | null> {
	if (!validChat(chat)) return null
	const owner = await scope(session)
	if (session.signal.aborted) return null
	if (!owner) return false
	const { chats, unknown } = read(owner)
	if (!Object.hasOwn(chats, chat)) return unknown ? false : null
	const choice = chats[chat]
	if (choice && validProfile(choice.id) && Number.isSafeInteger(choice.revision)) return choice
	return false
}

// Store only the ID and revision of a saved read-only profile. The false
// marker keeps tools disabled when the live choice cannot safely be restored.
export async function saveChatProfile(session: Session, chat: string, choice: ChatProfile | null) {
	if (!validChat(chat)) return
	const owner = await scope(session)
	if (!owner || session.signal.aborted) return
	const entry = read(owner)
	if (choice === null) delete entry.chats[chat]
	else entry.chats[chat] = choice && validProfile(choice.id) ? choice : false
	try {
		write(entry)
	} catch {
		try {
			write(empty(owner, true))
		} catch {
			// If storage is inaccessible, reads will use chat-only until it recovers.
		}
	}
}
