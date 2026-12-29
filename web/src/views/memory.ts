import type { Session } from '../core/session'
import type { Project } from '@sdk/types.gen'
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

const projectViews = new WeakMap<Session, Map<number, number>>()
const storageUnavailable = new WeakSet<Session>()
const positiveId = (value: unknown): value is number =>
	typeof value === 'number' && Number.isSafeInteger(value) && value > 0

function projectViewAddress(session: Session) {
	const user = session.user?.id
	return !session.guest && !session.signal.aborted && positiveId(user)
		? 'astering.ui.person.' + user + '.project-views'
		: undefined
}

function projectViewIds(session: Session, address: string) {
	if (storageUnavailable.has(session)) return projectViews.get(session) ?? new Map<number, number>()
	try {
		const stored = localStorage.getItem(address)
		const rows: unknown = stored && stored.length <= 4096 ? JSON.parse(stored) : []
		const ids = new Map<number, number>()
		if (Array.isArray(rows)) {
			for (const pair of rows.slice(-32)) {
				if (Array.isArray(pair) && pair.length === 2 && positiveId(pair[0]) && positiveId(pair[1]))
					ids.set(pair[0], pair[1])
			}
		}
		return ids
	} catch {
		return projectViews.get(session) ?? new Map<number, number>()
	}
}

// Persist only the selected view ID. The current authorized project must
// still contain that view. Search, filters and fragments stay out of storage.
export function projectViewPreference(session: Session, project?: Project) {
	const address = projectViewAddress(session)
	if (!address || !positiveId(project?.id)) return
	const id = projectViewIds(session, address).get(project.id)
	return id === undefined ? undefined : project.views?.find((view) => view.id === id)
}

export function rememberProjectView(session: Session, project: Project, viewId: number) {
	const address = projectViewAddress(session)
	if (
		!address ||
		!positiveId(project.id) ||
		!positiveId(viewId) ||
		!project.views?.some((view) => view.id === viewId)
	)
		return
	const choices = projectViewIds(session, address)
	if (choices.get(project.id) === viewId && Array.from(choices.keys()).at(-1) === project.id) return
	choices.delete(project.id)
	choices.set(project.id, viewId)
	if (choices.size > 32) choices.delete(choices.keys().next().value!)
	projectViews.set(session, choices)
	try {
		localStorage.setItem(address, JSON.stringify([...choices]))
		storageUnavailable.delete(session)
	} catch {
		storageUnavailable.add(session)
	}
}
