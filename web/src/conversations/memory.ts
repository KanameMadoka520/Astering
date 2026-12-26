import type { Session } from '../core/session'

// Resume only within a live authenticated tab. Storage does not carry text,
// results, URLs, profile selection, session ID or any authorization material.
const uuid = (id: unknown): id is string =>
	typeof id === 'string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(id)
export type Cursor = { turn: string; compact: boolean }
type Recall = {
	selected?: string
	active: Map<string, Cursor>
	key?: string
	started: boolean
}
const accounts = new WeakMap<Session, Recall>()
function record(session: Session) {
	const account = accounts.get(session)
	if (account) return account
	const value: Recall = { active: new Map(), started: false }
	accounts.set(session, value)
	session.signal.addEventListener(
		'abort',
		() => {
			accounts.delete(session)
			try {
				if (value.key) sessionStorage.removeItem(value.key)
			} catch {
				/* Storage is optional */
			}
			value.key = undefined
			value.active.clear()
		},
		{ once: true },
	)
	return value
}
function write(value: Recall) {
	if (!value.key) return
	try {
		if (!value.selected && !value.active.size) {
			sessionStorage.removeItem(value.key)
			return
		}
		const active = Array.from(value.active).slice(-32)
		sessionStorage.setItem(value.key, JSON.stringify({ selected: value.selected, active }))
	} catch {
		/* Memory-only mode */
	}
}
export function selectChat(session: Session, id: string) {
	if (session.signal.aborted) return
	const state = record(session)
	state.selected = uuid(id) ? id : ''
	write(state)
}
export function remember(session: Session, id: string, turn?: string, compact = false) {
	if (session.signal.aborted || !uuid(id)) return
	const state = record(session)
	if (uuid(turn)) state.active.set(id, { turn, compact })
	else state.active.delete(id)
	write(state)
}
export async function recover(session: Session, onSelected: (id: string) => void) {
	if (session.signal.aborted) return
	const state = record(session)
	if (state.started) {
		if (state.selected) onSelected(state.selected)
		return
	}
	state.started = true
	const key = await session.conversationScope().catch(() => undefined)
	if (session.signal.aborted || !key) return
	state.key = 'astering.conversations.v1.' + key
	const pending = new Map<string, Cursor>()
	try {
		const stored = sessionStorage.getItem(state.key)
		const raw = stored && stored.length < 8192 ? JSON.parse(stored) : null
		if (state.selected === undefined && uuid(raw?.selected)) {
			state.selected = raw.selected
			onSelected(raw.selected)
		}
		if (Array.isArray(raw?.active)) {
			for (const row of raw.active.slice(-32)) {
				if (
					!Array.isArray(row) ||
					!uuid(row[0]) ||
					!uuid(row[1]?.turn) ||
					typeof row[1].compact !== 'boolean' ||
					state.active.has(row[0])
				)
					continue
				pending.set(row[0], { turn: row[1].turn, compact: row[1].compact })
			}
		}
	} catch {
		/* Invalid or unavailable storage cannot block the shell. */
	}
	if (pending.size) {
		const { resume } = await import('./resume')
		resume(session, state.active, pending)
	}
	write(state)
}
