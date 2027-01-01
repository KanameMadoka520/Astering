import type { QueryClient, QueryFilters } from '@tanstack/svelte-query'

// The channel only carries an invalidation bit. Neither requests nor responses
// leave this tab. The server still authorizes each query, including on refocus.
const projects = new Set([
	'projects',
	'sharing',
	'backdrop',
	'background-editor',
	'columns',
	'announcement',
	'labels',
	'assignable',
	'saved-filter',
	'project-versions',
])
const tasks = new Set([
	'board',
	'views',
	'task',
	'upcoming',
	'history',
	'calendar-tasks',
	'comments',
	'task-reactions',
	'routine',
	'routine-history',
	'attachments',
	'drive',
	'time-tasks',
])
const wellness = new Set(['wellness', 'drive', 'storage'])
const TASK = 1,
	PROJECT = 2,
	WELLNESS = 4,
	ALL = TASK | PROJECT | WELLNESS

export function affected(change: number, kind: unknown) {
	if (typeof kind !== 'string') return false
	return !!(
		(change & TASK && tasks.has(kind)) ||
		(change & PROJECT && projects.has(kind)) ||
		(change & WELLNESS && wellness.has(kind))
	)
}

// Membership can grant or revoke a whole subtree and change which project
// notifications are readable. Ordinary workspace writes use affected().
export function projectAccessAffected(kind: unknown) {
	return kind === 'notifications' || affected(PROJECT | TASK, kind)
}

export function mutation(path: string) {
	if (/^\/api\/v2\/(?:tasks|task-comments)(?:\/|$)/.test(path)) return TASK
	if (/^\/api\/v2\/projects\/\d+\/(?:tasks|views\/\d+\/(?:buckets|tasks))(?:\/|$)/.test(path)) return TASK
	if (/^\/api\/v2\/(?:projects|teams|filters|labels)(?:\/|$)/.test(path)) return PROJECT | TASK
	if (/^\/api\/v2\/drive\/files\/\d+\/cover$/.test(path)) return PROJECT
	if (path === '/api/v2/drive/project-files/attach') return TASK
	return 0
}

export async function workspaceChannel(identity: string) {
	// Distinct login sessions of one or more users must not learn about
	// each other's activity. Do not fall back to a public channel name.
	const bytes = new TextEncoder().encode('astering.workspace.v1/' + identity)
	const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))
	return 'astering.workspace.' + Array.from(hash, (b) => b.toString(16).padStart(2, '0')).join('')
}

export function shareWorkspace(
	identity: string,
	signal: AbortSignal,
	cache: QueryClient,
	site?: import('./siteConnection').SiteConnection,
) {
	if (signal.aborted || typeof BroadcastChannel === 'undefined' || !globalThis.crypto?.subtle) return
	let channel: BroadcastChannel | undefined
	let outgoing = 0,
		incoming = 0,
		lastFlush = 0
	let receiveTimer: number | undefined
	const visible = () => !document.hidden && (site?.online ?? navigator.onLine !== false) && !signal.aborted

	// Skip unchanged, inactive data until it is needed. Stop an old in-flight
	// response from overwriting the result of a newer change from another tab.
	async function flush() {
		receiveTimer = undefined
		if (!incoming || !visible()) return
		const bits = incoming
		incoming = 0
		lastFlush = Date.now()
		const filters: QueryFilters = { predicate: (q) => affected(bits, q.queryKey[0]) }
		await cache.cancelQueries(filters)
		if (signal.aborted) return
		await cache.invalidateQueries({ ...filters, refetchType: visible() ? 'active' : 'none' })
	}

	function schedule() {
		if (incoming && visible() && receiveTimer === undefined)
			receiveTimer = window.setTimeout(
				() => void flush(),
				Math.max(90, Math.min(1200, lastFlush + 1200 - Date.now())),
			)
	}
	function send() {
		if (!outgoing || !channel || signal.aborted) return
		channel.postMessage(outgoing)
		outgoing = 0
	}
	signal.addEventListener(
		'abort',
		() => {
			clearTimeout(receiveTimer)
			channel?.close()
			channel = undefined
		},
		{ once: true },
	)
	void workspaceChannel(identity)
		.then((name) => {
			if (signal.aborted) return
			channel = new BroadcastChannel(name)
			channel.onmessage = ({ data }) => {
				if (typeof data !== 'number' || !Number.isInteger(data) || data < 1 || data > ALL) return
				incoming |= data
				schedule()
			}
			document.addEventListener('visibilitychange', schedule, { signal })
			if (site)
				site.listen((online) => {
					if (online) schedule()
				})
			else window.addEventListener('online', schedule, { signal })
			send()
		})
		.catch(() => {
			/* Browser policy may disallow local communication. Existing focus revalidation remains. */
		})
	return (change?: Request | 'wellness') => {
		outgoing |= change === 'wellness' ? WELLNESS : change ? mutation(new URL(change.url).pathname) : PROJECT | TASK
		send()
	}
}
