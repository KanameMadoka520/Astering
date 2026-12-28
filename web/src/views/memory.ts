import type { Session } from '../core/session'
import type { Kind, Params } from './filters'
import { viewPath } from './filters'

// Only remember tab filters while using this signed-in session. Never persist search terms.
const routes = new WeakMap<Session, Map<string, string>>()
const key = (project: number, view: number) => '/projects/' + project + '/' + view
export function remember(session: Session, pid: number, vid: number, kind: Kind, params: Params) {
	rememberPath(session, pid, vid, viewPath(pid, vid, kind, params))
}
export function rememberPath(session: Session, pid: number, vid: number, path: string) {
	let memory = routes.get(session)
	if (!memory) {
		memory = new Map()
		routes.set(session, memory)
		const owned = memory
		session.signal.addEventListener('abort', () => owned.clear(), { once: true })
	}
	const id = key(pid, vid)
	memory.delete(id)
	memory.set(id, path)
	if (memory.size > 32) memory.delete(memory.keys().next().value!)
}
export function lastView(session: Session, pid: number, vid: number) {
	const id = key(pid, vid)
	return routes.get(session)?.get(id) ?? id
}
