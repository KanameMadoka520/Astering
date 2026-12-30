import type { ToolModules } from '@sdk/types.gen'
import type { Session } from '../core/session'
import type { Navigation } from '../core/navigation.svelte'

export type Dock = { id: string; select: (id: string) => void }
export type Activity = 'working' | 'waiting' | 'unread' | ''
type Entry = { activity: Exclude<Activity, ''>; reply?: string }
type Panel = { showChat: (id: string) => void; minimize: () => void }
type Ledger = {
	panel?: Panel
	state: Map<string, Entry>
	listeners: Set<(id: string, state: Activity) => void>
}
const accounts = new WeakMap<Session, Ledger>()
function records(s: Session) {
	let a = accounts.get(s)
	if (!a) {
		a = { state: new Map(), listeners: new Set() }
		accounts.set(s, a)
		s.signal.addEventListener(
			'abort',
			() => {
				a?.listeners.clear()
				a?.state.clear()
				accounts.delete(s)
			},
			{ once: true },
		)
	}
	return a
}
export function bindPanel(session: Session, panel: Panel) {
	const ledger = records(session)
	ledger.panel = panel
	return () => {
		if (ledger.panel === panel) ledger.panel = undefined
	}
}
export function panelFor(session: Session) {
	if (!session.signal.aborted && !session.guest) return accounts.get(session)?.panel
}
export function status(session: Session, id: string, activity: Activity, latestReply?: string) {
	if (session.signal.aborted || !id) return
	const { state, listeners } = records(session)
	const prior = state.get(id)
	const reply = activity === 'unread' ? latestReply : undefined
	if ((prior?.activity ?? '') === activity && prior?.reply === reply) return
	if (activity) state.set(id, { activity, reply })
	else state.delete(id)
	if (prior?.activity === activity) return
	for (const listener of listeners) listener(id, activity)
}
export function markRead(s: Session, id: string, reply: string) {
	const entry = accounts.get(s)?.state.get(id)
	if (entry?.activity === 'unread' && entry.reply === reply) status(s, id, '')
}
export function monitor(s: Session, id: string, notify: (state: Activity) => void) {
	const ledger = records(s)
	const emit = (key: string, state: Activity) => {
		if (key === id) notify(state)
	}
	notify(ledger.state.get(id)?.activity ?? '')
	ledger.listeners.add(emit)
	return () => ledger.listeners.delete(emit)
}
function positive(n: unknown) {
	const id = typeof n === 'number' ? n : /^[1-9]\d*$/.test(String(n)) ? Number(n) : 0
	return Number.isSafeInteger(id) && id > 0 ? id : undefined
}
// Preserve the explicitly linked project when starting a conversation or
// opening history, but never forward temporary draft, dialog or hash data.
export function chatLink(nav: Navigation, id = '') {
	const project =
		nav.current.name === 'ai' ? positive(nav.url.searchParams.get('project')) : positive(nav.current.project)
	const params = new URLSearchParams()
	if (id) params.set('chat', id)
	if (project) params.set('project', String(project))
	return params.size ? '/ai?' + params.toString() : '/ai'
}

// Never send a URL, query string, note content, title or modal text. Page
// hints do not alter the current profile's write allowlist or tool grants.
export function pageHints(nav: Navigation, configured?: number, grants?: ToolModules) {
	if (grants?.project_tasks === 'off') return { project_id: undefined, page_context: '' }
	const view = nav.current
	const project_id =
		positive(configured) ??
		(view.name === 'ai' ? positive(nav.url.searchParams.get('project')) : positive(view.project))
	const task_id =
		(view.name === 'task' || view.name === 'project') && (!project_id || project_id === view.project)
			? positive(view.task)
			: undefined
	return {
		project_id,
		page_context: JSON.stringify({
			page: view.name,
			project_id,
			task_id,
			view_id: view.project === project_id ? positive(view.view) : undefined,
		}),
	}
}
