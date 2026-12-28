import { openView } from '../core/viewLoader'

// A click loads only the public module. Its real queries run after the
// normal navigation guards accept the change. Route and click use one loader.
export const pages = {
	'/': () => openView('workspace/Dashboard', () => import('../workspace/Dashboard.svelte')),
	'/projects': () => openView('workspace/Library', () => import('../workspace/Library.svelte')),
	'/filters': () => openView('filters/Filters', () => import('../filters/Filters.svelte')),
	'/tasks/by/upcoming': () => openView('calendar/Upcoming', () => import('../calendar/Upcoming.svelte')),
	'/calendar': () => openView('calendar/Calendar', () => import('../calendar/Calendar.svelte')),
	'/time-tracking': () => openView('time/Clock', () => import('../time/Clock.svelte')),
	'/notes': () => openView('notes/Notes', () => import('../notes/Notes.svelte')),
	'/compass': () => openView('compass/Compass', () => import('../compass/Compass.svelte')),
	'/projects/history': () => openView('history/History', () => import('../history/History.svelte')),
	'/ai': () => openView('conversations/Conversations', () => import('../conversations/Conversations.svelte')),
	'/automations': () =>
		openView('automations/Automations', () => import('../automations/Automations.svelte')),
	'/labels': () => openView('labels/Labels', () => import('../labels/Labels.svelte')),
	'/drive': () => openView('drive/Drive', () => import('../drive/Drive.svelte')),
	'/teams': () => openView('sharing/Teams', () => import('../sharing/Teams.svelte')),
} as const
export type PagePath = keyof typeof pages

export function isPage(path: string): path is PagePath {
	return Object.hasOwn(pages, path)
}
