import { openView } from '../core/viewLoader'

// Mount a resolved module in the same update as the URL. Only cache public
// code, never component instances, query results, permissions or failures.
function page<T extends object>(id: string, load: () => Promise<T>) {
	let loaded: T | undefined
	let pending: Promise<T> | undefined
	return (manual = false): T | Promise<T> => {
		if (import.meta.env.DEV) return load()
		if (loaded) return loaded
		return (pending ??= openView(id, load, manual).then(
			(module) => {
				pending = undefined
				loaded = module
				return module
			},
			(error) => {
				pending = undefined
				throw error
			},
		))
	}
}

// A click loads only the public module. Its real queries run after the
// normal navigation guards accept the change. Route and click use one loader.
export const pages = {
	'/': page('workspace/Dashboard', () => import('../workspace/Dashboard.svelte')),
	'/projects': page('workspace/Library', () => import('../workspace/Library.svelte')),
	'/filters': page('filters/Filters', () => import('../filters/Filters.svelte')),
	'/tasks/by/upcoming': page('calendar/Upcoming', () => import('../calendar/Upcoming.svelte')),
	'/calendar': page('calendar/Calendar', () => import('../calendar/Calendar.svelte')),
	'/time-tracking': page('time/Clock', () => import('../time/Clock.svelte')),
	'/notes': page('notes/Notes', () => import('../notes/Notes.svelte')),
	'/wellness': page('wellness/Wellness', () => import('../wellness/Wellness.svelte')),
	'/compass': page('compass/Compass', () => import('../compass/Compass.svelte')),
	'/projects/history': page('history/History', () => import('../history/History.svelte')),
	'/ai': page('conversations/Conversations', () => import('../conversations/Conversations.svelte')),
	'/automations': page('automations/Automations', () => import('../automations/Automations.svelte')),
	'/labels': page('labels/Labels', () => import('../labels/Labels.svelte')),
	'/drive': page('drive/Drive', () => import('../drive/Drive.svelte')),
	'/teams': page('sharing/Teams', () => import('../sharing/Teams.svelte')),
} as const
export type PagePath = keyof typeof pages

export function isPage(path: string): path is PagePath {
	return Object.hasOwn(pages, path)
}
