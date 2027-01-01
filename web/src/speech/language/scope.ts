import { isConversationId } from '../../conversations/identifier'

// A date, project or conversation URL can supply context, never a grant.
// The resolver still requires the project in this account's readable list.
export function currentProject(route: { name: string; project?: number | null }, params: URLSearchParams) {
	if (
		route.name === 'calendar' ||
		route.name === 'history' ||
		route.name === 'ai' ||
		(route.name === 'drive' && params.get('view') === 'team')
	) {
		const ids = params.getAll('project')
		if (ids.length !== 1 || !/^[1-9]\d*$/u.test(ids[0])) return
		const id = Number(ids[0])
		return Number.isSafeInteger(id) ? id : undefined
	}
	const id = route.project
	return id && id > 0 && Number.isSafeInteger(id) ? id : undefined
}

// Only an editor opened inside Arona can inherit its current context.
// Never switch to a new draft silently if the current URL is ambiguous.
export function preferencesInPlace(current: URL) {
	if (current.pathname !== '/ai') return
	const chats = current.searchParams.getAll('chat')
	if (chats.length > 1 || (chats.length && !isConversationId(chats[0]))) return
	const project = currentProject({ name: 'ai' }, current.searchParams)
	if (current.searchParams.has('project') && !project) return
	const url = new URL('/ai', current.origin)
	if (chats.length) url.searchParams.set('chat', chats[0])
	if (project) url.searchParams.set('project', String(project))
	url.searchParams.set('panel', 'preferences')
	return url
}
