import type { Project } from '@sdk/types.gen'

export type EntryAction = 'new' | 'edit' | 'archive' | 'duplicate' | 'delete' | 'info'

export function projectEntry(path: string) {
	const match =
		/^\/projects\/(?:(new)|([1-9]\d*)\/(?:(new|info)|settings\/(edit|archive|duplicate|delete)))\/?$/.exec(
			path,
		)
	if (!match) return
	const project = match[2] ? Number(match[2]) : null
	if (project !== null && !Number.isSafeInteger(project)) return
	const action = (match[1] || match[3] || match[4]) as EntryAction
	return { name: 'projectAction', project, action, task: null, view: null } as const
}

export function allowed(
	action: EntryAction,
	project: Project | undefined,
	guest: boolean,
	expected: number | null,
) {
	if (guest) return false
	if (expected === null) return action === 'new'
	if (!project || project.id !== expected || expected <= 0) return false
	if (action === 'info' || action === 'duplicate') return true
	if (action === 'archive') return project.max_permission === 2
	if (project.is_archived) return false
	return action === 'delete' ? project.max_permission === 2 : (project.max_permission ?? 0) >= 1
}

export function canonical(address: URL) {
	// Installed .81 launchers may retain old shortcuts after the update.
	const period = /^\/tasks\/by\/(week|month)\/?$/.exec(address.pathname)
	if (period) {
		const copy = new URL(address.href)
		copy.pathname = '/tasks/by/upcoming'
		copy.searchParams.set('from', 'now')
		copy.searchParams.set('to', period[1] === 'week' ? 'now+7d' : 'now+30d')
		return copy
	}
	if (!/^\/lists(?:\/|$)/.test(address.pathname)) return address
	const copy = new URL(address.href)
	copy.pathname = copy.pathname.replace(/^\/lists/, '/projects')
	return copy
}
