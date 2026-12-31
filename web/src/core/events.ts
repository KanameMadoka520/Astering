import type { Query, QueryClient, QueryFilters } from '@tanstack/svelte-query'
import type { Project } from '@sdk/types.gen'
import { modules } from './modules'
import { projectAccessAffected } from './workspaceChanges'
import type { SiteConnection } from './siteConnection'

// The socket signals changes. Only authenticated HTTP reads feed the UI.
// Don't put event payloads, notification text or connection names in caches.
const notifications = 'notification.created'
const connections = 'ai.connections.changed'
const projectAccess = 'project.access.changed'
const userPreferences = 'user.preferences.changed'
const modelPreferences = 'ai.preferences.changed'
const initialEvents = [notifications, connections]
const connectionQueries = [
	['arona', 'settings'],
	['notes', 'models'],
	['notes', 'live-connections'],
	['wellness', 'settings'],
] as const
const timers = ['timer.created', 'timer.updated', 'timer.deleted']
const taskNotices = new Set(['task.comment', 'task.mentioned', 'task.assigned', 'task.deleted'])
type Listen = {
	site?: SiteConnection
	user: number
	cache: QueryClient
	signal: AbortSignal
	token: () => string
	online: (value: boolean) => void
	changed: () => void
	checkDirectory: () => void
	preferences?: () => void
	notebook?: (members: boolean) => void
}
type Packet =
	| { kind: 'ready'; subscribed: boolean; watchesProjects: boolean }
	| { kind: 'rejected' }
	| { kind: 'notifications'; id: number; task?: number; comments?: true; projects?: true }
	| {
			kind:
				| 'connections'
				| 'timers'
				| 'project-access'
				| 'model-preferences'
				| 'preferences'
				| 'notes'
				| 'note-members'
	  }
const id = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n > 0
export function packet(raw: unknown, user: number): Packet | undefined {
	if (typeof raw !== 'string' || raw.length > 262144 || !id(user)) return
	let body
	try {
		body = JSON.parse(raw)
	} catch {
		return
	}
	if (!body || typeof body !== 'object' || Array.isArray(body)) return
	if (body.error)
		return ['auth_required', 'invalid_token'].includes(body.error) ? { kind: 'rejected' } : undefined
	if (body.action === 'auth.success' && body.success === true)
		return {
			kind: 'ready',
			watchesProjects: Array.isArray(body.subscribed) && body.subscribed.includes(projectAccess),
			subscribed:
				Array.isArray(body.subscribed) && initialEvents.every((name) => body.subscribed.includes(name)),
		}
	const data = body.data
	if (!data || typeof data !== 'object' || Array.isArray(data)) return
	if (body.event === notifications && id(data.id)) {
		const task = data.notification?.task?.id
		const notice: Packet = { kind: 'notifications', id: data.id }
		if (data.name === 'team.member.added') notice.projects = true
		if (taskNotices.has(data.name) && id(task)) {
			notice.task = task
			if (data.name === 'task.comment') notice.comments = true
		}
		return notice
	}
	if (body.event === connections && data.user_id === user) return { kind: 'connections' }
	if (data.user_id === user && Object.keys(data).length === 1) {
		if (body.event === 'notes.changed') return { kind: 'notes' }
		if (body.event === 'notes.members.changed') return { kind: 'note-members' }
		if (body.event === userPreferences) return { kind: 'preferences' }
		if (body.event === modelPreferences) return { kind: 'model-preferences' }
	}
	if (body.event === projectAccess && data.user_id === user && Object.keys(data).length === 1)
		return { kind: 'project-access' }
	if (timers.includes(body.event) && data.user_id === user && id(data.id)) return { kind: 'timers' }
}

export function retryDelay(attempt: number, random = Math.random()) {
	return Math.round(Math.min(120_000, 3000 * 2 ** Math.min(6, attempt)) * (0.75 + random / 2))
}

export function observeChanges({
	user,
	cache,
	signal,
	token,
	online,
	changed,
	checkDirectory,
	preferences,
	notebook,
	site,
}: Listen) {
	if (
		signal.aborted ||
		!id(user) ||
		typeof WebSocket === 'undefined' ||
		!['https:', 'http:'].includes(location.protocol)
	)
		return
	const address = new URL('/api/v2/ws', location.origin)
	address.protocol = location.protocol === 'https:' ? 'wss:' : 'ws:'
	const visible = () => !signal.aborted && !document.hidden && (site?.online ?? navigator.onLine !== false)
	const track = () => modules(cache.getQueryData(['settings', 'capabilities'])).includes('time_tracking')
	const queries = cache.getQueryCache()
	const reads = new Set<Query>(),
		seen = new Set<number>()
	let socket: WebSocket | undefined
	let reconnect: number | undefined, timeout: number | undefined, debounce: number | undefined
	let accessPending = false
	let authorized = false,
		tracking = false,
		waiting = false,
		dirty = false,
		denied = false,
		gap = false,
		linked = false
	let connectionUpdate: 'check' | 'changed' | undefined
	let attempts = 0,
		lastFlush = 0,
		nextProbe = 0
	function scheduleReads() {
		if (debounce !== undefined || !visible() || (!reads.size && !connectionUpdate)) return
		const interval = accessPending ? 240 : 1500
		debounce = window.setTimeout(
			() => {
				debounce = undefined
				if (!visible()) return
				lastFlush = Date.now()
				let pending = false
				for (const query of reads) {
					if (query.state.fetchStatus !== 'idle') {
						pending ||= accessPending && projectAccessAffected(query.queryKey[0])
						continue
					}
					reads.delete(query)
					void cache.invalidateQueries({ queryKey: query.queryKey, exact: true }, { cancelRefetch: false })
				}
				accessPending = pending
				const update = connectionUpdate
				connectionUpdate = undefined
				if (update === 'check') checkDirectory()
				if (update === 'changed') changed()
			},
			Math.max(accessPending ? 45 : 100, Math.min(interval, interval + lastFlush - Date.now())),
		)
	}
	function refresh(filter: QueryFilters) {
		for (const query of queries.findAll(filter)) {
			// Inactive cached pages are stale if reopened, with no background GET.
			if (query.isActive()) reads.add(query)
			else query.invalidate()
		}
		scheduleReads()
	}
	function refreshConnections(reason: 'check' | 'changed') {
		if (connectionUpdate !== 'changed') connectionUpdate = reason
		for (const queryKey of connectionQueries) refresh({ queryKey })
	}
	function refreshAccess() {
		// Interrupt the normal inbox debounce only once per access burst.
		// A GET in flight keeps the fast trailing read until it settles.
		if (!accessPending) {
			accessPending = true
			clearTimeout(debounce)
			debounce = undefined
		}
		refresh({ predicate: (query) => projectAccessAffected(query.queryKey[0]) })
		if (!reads.size) accessPending = false
	}
	function schedule(delay: number) {
		if (reconnect !== undefined || !visible() || socket || denied) return
		reconnect = window.setTimeout(open, Math.max(delay, Math.min(150000, nextProbe - Date.now())))
	}
	function close() {
		const old = socket
		socket = undefined
		gap ||= linked
		authorized = waiting = dirty = false
		tracking = false
		online(false)
		clearTimeout(timeout)
		clearTimeout(reconnect)
		reconnect = undefined
		if (!old) return
		old.onmessage = old.onclose = old.onopen = old.onerror = null
		old.close()
	}
	function fail(permanent = false) {
		const handshake = !authorized
		close()
		denied = permanent
		if (permanent) return
		// Browsers hide 429/503 and response headers on upgrade failure.
		// Delay anonymous probes even if users switch tabs in the meantime.
		if (handshake) nextProbe = Date.now() + retryDelay(attempts + 4)
		// Stop probing older sites that have no real-time endpoint. Recheck
		// on the next foreground/network transition. HTTP polling stays on.
		if (!linked && attempts >= 2) return
		schedule(retryDelay(attempts++))
	}
	function send(value: Record<string, string | string[] | boolean>) {
		if (!socket || socket.readyState !== WebSocket.OPEN || !visible()) return false
		try {
			socket.send(JSON.stringify(value))
			return true
		} catch {
			fail()
			return false
		}
	}
	function authorize() {
		if (waiting) {
			dirty = true
			return
		}
		const auth = { action: 'auth', token: token() }
		// .81 ignores optional fields. Earlier 3.0 servers reject unknown
		// names inside initial_events, so negotiate access hints separately.
		const subscription = {
			...auth,
			initial_events: initialEvents,
			watch_project_access: true,
			...(preferences ? { watch_preferences: true } : {}),
			...(notebook ? { watch_notes: true } : {}),
		}
		if (!send(authorized ? auth : subscription)) return
		waiting = true
		clearTimeout(timeout)
		timeout = window.setTimeout(() => fail(), 12000)
	}
	function syncTimers() {
		const enabled = track()
		if (!authorized || enabled === tracking) return
		for (const event of timers) {
			if (!send({ action: enabled ? 'subscribe' : 'unsubscribe', event })) return
		}
		tracking = enabled
		if (!enabled) for (const query of reads) if (query.queryKey[0] === 'time-entries') reads.delete(query)
	}
	function receive(raw: unknown) {
		const value = packet(raw, user)
		if (!value) return
		if (value.kind === 'rejected') return fail(true)
		if (value.kind === 'ready') {
			if (!waiting) return
			clearTimeout(timeout)
			waiting = false
			if (!authorized) {
				// .81 ignores initial_events. Keep the legacy handshake until
				// the peer has explicitly confirmed the full initial set.
				if (!value.subscribed)
					for (const event of initialEvents) if (!send({ action: 'subscribe', event })) return
				authorized = linked = true
				syncTimers()
				if (!authorized) return
				nextProbe = 0
				attempts = 0
				online(true)
				// Cover the gap between the login snapshot and the first subscription.
				preferences?.()
				// Don't overlap the first lazy GET. After a gap all active
				// affected queries must reconcile; no writes are replayed.
				if (gap || cache.getQueriesData({ queryKey: ['notifications'] }).some(([, data]) => !!data))
					refresh({ queryKey: ['notifications'] })
				// A first connection can miss a grant made after a directory read.
				// Checking the directory doesn't imply a change to an active recorder.
				if (gap) refreshConnections('changed')
				else if (
					connectionQueries.some((queryKey) => {
						const state = cache.getQueryState(queryKey)
						return state?.data !== undefined || state?.fetchStatus === 'fetching'
					})
				)
					refreshConnections('check')
				if (gap) {
					if (track()) refresh({ queryKey: ['time-entries'] })
					refreshAccess()
				} else if (value.watchesProjects) {
					// Revocation can commit after the initial catalog read but
					// before LISTEN has this subscriber. Do not fetch a personal
					// board twice or issue a request for a still unused directory.
					const catalog = cache.getQueryState<Project[]>(['projects'])
					if (
						catalog?.fetchStatus === 'fetching' ||
						(Array.isArray(catalog?.data) &&
							catalog.data.some((p) => (p.id ?? 0) > 0 && p.owner?.id !== user))
					)
						refresh({ queryKey: ['projects'], exact: true })
				}
				gap = false
			}
			if (dirty) {
				dirty = false
				authorize()
			}
			return
		}
		if (!authorized) return
		if (value.kind === 'notifications') {
			if (seen.has(value.id)) return
			if (seen.size === 64) seen.delete(seen.values().next().value!)
			seen.add(value.id)
			refresh({ queryKey: ['notifications'] })
			if (value.projects) refresh({ queryKey: ['projects'] })
			if (value.task) {
				refresh({ queryKey: ['task', value.task], exact: true, type: 'active' })
				if (value.comments) refresh({ queryKey: ['comments', value.task], type: 'active' })
			}
		} else if (value.kind === 'connections') refreshConnections('changed')
		else if (value.kind === 'preferences') preferences?.()
		else if (value.kind === 'notes' || value.kind === 'note-members')
			notebook?.(value.kind === 'note-members')
		else if (value.kind === 'model-preferences') refreshConnections('check')
		else if (value.kind === 'project-access') refreshAccess()
		else if (value.kind === 'timers' && tracking) refresh({ queryKey: ['time-entries'] })
	}
	function open() {
		reconnect = undefined
		if (!visible() || socket || denied) return
		try {
			const current = new WebSocket(address.href)
			socket = current
			current.onopen = () => {
				if (current === socket) authorize()
			}
			current.onmessage = ({ data }) => {
				if (current === socket && visible()) receive(data)
			}
			current.onclose = ({ code }) => {
				if (current === socket) fail(code === 1008)
			}
			// The close event carries the status. Bound stalled handshakes.
			timeout = window.setTimeout(() => fail(), 12000)
		} catch {
			fail()
		}
	}
	function suspend() {
		if (signal.aborted) return
		close()
		clearTimeout(debounce)
		debounce = undefined
		accessPending = false
		reads.clear()
		connectionUpdate = undefined
	}
	function resume() {
		if (!visible()) return suspend()
		if (!linked && Date.now() >= nextProbe) attempts = 0
		schedule(350)
	}
	const options = { signal }
	// Instance metadata may arrive after socket authentication.
	const unobserve = queries.subscribe((event) => {
		const { query } = event
		if (query.queryKey[0] === 'settings' && query.queryKey[1] === 'capabilities') syncTimers()
		if (event.type === 'removed') reads.delete(query)
		if (event.type !== 'updated' || !reads.has(query)) return
		// A GET started since the signal already covers it. An older GET
		// finishes first and earns at most one trailing read for a burst.
		if (event.action.type === 'fetch') reads.delete(query)
		else if (query.state.fetchStatus === 'idle') scheduleReads()
	})
	document.addEventListener('visibilitychange', resume, options)
	if (site) site.listen((connected) => (connected ? resume() : suspend()))
	else {
		window.addEventListener('offline', suspend, options)
		window.addEventListener('online', resume, options)
	}
	window.addEventListener('pagehide', suspend, options)
	window.addEventListener('pageshow', resume, options)
	signal.addEventListener(
		'abort',
		() => {
			unobserve()
			close()
			clearTimeout(debounce)
			seen.clear()
			reads.clear()
			connectionUpdate = undefined
		},
		{ once: true },
	)
	schedule(850)
	return () => {
		if (!visible()) {
			denied = false
			return
		}
		if (socket?.readyState === WebSocket.OPEN) authorize()
		else if (denied) {
			denied = false
			attempts = 0
			schedule(250)
		}
	}
}
