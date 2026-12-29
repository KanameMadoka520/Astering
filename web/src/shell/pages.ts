import { openView } from '../core/viewLoader'

// Mount a resolved module in the same update as the URL. Only cache public
// code, never component instances, query results, permissions or failures.
function page<T extends object>(load: () => Promise<T>) {
	let loaded: T | undefined
	let pending: Promise<T> | undefined
	return (): T | Promise<T> => {
		if (import.meta.env.DEV) return load()
		if (loaded) return loaded
		return (pending ??= load().then(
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
	'/': page(() => openView('workspace/Dashboard', () => import('../workspace/Dashboard.svelte'))),
	'/projects': page(() => openView('workspace/Library', () => import('../workspace/Library.svelte'))),
	'/filters': page(() => openView('filters/Filters', () => import('../filters/Filters.svelte'))),
	'/tasks/by/upcoming': page(() =>
		openView('calendar/Upcoming', () => import('../calendar/Upcoming.svelte')),
	),
	'/calendar': page(() => openView('calendar/Calendar', () => import('../calendar/Calendar.svelte'))),
	'/time-tracking': page(() => openView('time/Clock', () => import('../time/Clock.svelte'))),
	'/notes': page(() => openView('notes/Notes', () => import('../notes/Notes.svelte'))),
	'/compass': page(() => openView('compass/Compass', () => import('../compass/Compass.svelte'))),
	'/projects/history': page(() => openView('history/History', () => import('../history/History.svelte'))),
	'/ai': page(() =>
		openView('conversations/Conversations', () => import('../conversations/Conversations.svelte')),
	),
	'/automations': page(() =>
		openView('automations/Automations', () => import('../automations/Automations.svelte')),
	),
	'/labels': page(() => openView('labels/Labels', () => import('../labels/Labels.svelte'))),
	'/drive': page(() => openView('drive/Drive', () => import('../drive/Drive.svelte'))),
	'/teams': page(() => openView('sharing/Teams', () => import('../sharing/Teams.svelte'))),
} as const
export type PagePath = keyof typeof pages

export function isPage(path: string): path is PagePath {
	return Object.hasOwn(pages, path)
}
