import * as api from '@sdk/sdk.gen'
import type { Session } from '../core/session'

// TanStack retains each queryFn while its entry stays cached. A factory with
// a nested function gets inlined by the production bundler inside the Svelte
// component. The resulting closure can retain an entire detached dialog.
// Bind only plain arguments to these module-level functions.
type Client = Session['client']
type Read = { signal: AbortSignal }
type Page = { page: number; per_page: number; order_by: 'asc' | 'desc'; q: string }

const read = {
	async comments(client: Client, id: number, query: Page, { signal }: Read) {
		return (await api.taskCommentsList({ client, signal, path: { task: id }, query })).data
	},
	async reactions(client: Client, id: number, { signal }: Read) {
		return (await api.reactionsList({ client, signal, path: { entitykind: 'tasks', entityid: id } })).data
	},
	async assignees(client: Client, project: number, q: string, { signal }: Read) {
		return (
			(await api.projectsUsersSearch({ client, path: { project }, query: { q }, signal })).data.items ?? []
		)
	},
}
export function commentPage(client: Client, id: number, page: number, desc: boolean, term: string) {
	const query: Page = { page, per_page: 12, order_by: desc ? 'desc' : 'asc', q: term }
	return {
		queryKey: ['comments', id, query],
		queryFn: read.comments.bind(null, client, id, query),
	}
}
export function taskReactions(client: Client, id: number) {
	return {
		queryKey: ['task-reactions', id],
		queryFn: read.reactions.bind(null, client, id),
	}
}
export function possibleAssignees(client: Client, project: number, q: string, enabled: boolean) {
	return {
		queryKey: ['assignable', project, q],
		enabled,
		queryFn: read.assignees.bind(null, client, project, q),
	}
}
