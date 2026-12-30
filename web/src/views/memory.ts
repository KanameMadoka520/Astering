import { cloudValue, saveCloud, seedCloud } from '../core/cloudPreferences'
import type { Session } from '../core/session'
import type { Project } from '@sdk/types.gen'
import type { Kind, Params } from './filters'
import { viewPath } from './filters'

// Only remember tab filters while using this signed-in session. Never persist search terms.
const routes = new WeakMap<Session, Map<string, string>>()
const key = (project: number, view: number) => '/projects/' + project + '/' + view
export function remember(
	session: Session,
	pid: number,
	vid: number,
	kind: Kind,
	params: Params,
	options: Parameters<typeof viewPath>[4],
) {
	rememberPath(session, pid, vid, viewPath(pid, vid, kind, params, options))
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

export const projectViewCloudKey = 'project.views'
const positiveId = (value: unknown): value is number =>
	typeof value === 'number' && Number.isSafeInteger(value) && value > 0

type Choice = { id: number; used: number }

function projectViewIds(session: Session) {
	const user = session.user?.id
	if (session.guest || session.signal.aborted || !positiveId(user)) return {}
	if (cloudValue(session, projectViewCloudKey) === undefined) {
		try {
			const stored = localStorage.getItem('astering.ui.person.' + user + '.project-views')
			const rows: unknown = stored && stored.length <= 4096 ? JSON.parse(stored) : []
			const legacy: Record<string, Choice> = {}
			if (Array.isArray(rows)) {
				for (const [index, pair] of rows.slice(-32).entries()) {
					if (Array.isArray(pair) && pair.length === 2 && positiveId(pair[0]) && positiveId(pair[1]))
						legacy[pair[0]] = { id: pair[1], used: index }
				}
			}
			if (Object.keys(legacy).length) seedCloud(session, projectViewCloudKey, legacy)
		} catch {
			// Old browser storage may be unavailable or malformed.
		}
	}
	const value = cloudValue(session, projectViewCloudKey)
	return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, Choice>) : {}
}

// Only the selected view ID is stored. The authorized project must still contain it.
export function projectViewPreference(session: Session, project?: Project) {
	if (!positiveId(project?.id)) return
	const id = projectViewIds(session)[project.id]?.id
	return project.views?.find((view) => view.id === id)
}

export function rememberProjectView(session: Session, project: Project, viewId: number) {
	if (
		session.guest ||
		session.signal.aborted ||
		!positiveId(project.id) ||
		!positiveId(viewId) ||
		!project.views?.some((view) => view.id === viewId)
	)
		return
	const choices = projectViewIds(session)
	if (choices[project.id]?.id === viewId) return
	const patch: Record<string, Choice | null> = { [project.id]: { id: viewId, used: Date.now() } }
	const other = Object.entries(choices).filter(([id]) => id !== String(project.id))
	other.sort(([, a], [, b]) => (b?.used ?? 0) - (a?.used ?? 0))
	for (const [id] of other.slice(31)) patch[id] = null
	saveCloud(session, projectViewCloudKey, patch)
}
