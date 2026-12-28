import type { Query, QueryClient } from '@tanstack/svelte-query'
import { modules } from './modules'

// The socket signals changes. Only authenticated HTTP reads feed the UI.
// Don't put event payloads, notification text or connection names in caches.
const notifications = 'notification.created'
const connections = 'ai.connections.changed'
const timers = ['timer.created', 'timer.updated', 'timer.deleted']
const taskNotices = new Set(['task.comment', 'task.mentioned', 'task.assigned', 'task.deleted'])
type Topic = 'notifications' | 'connections' | 'timers'
type Listen = {
	user: number
	cache: QueryClient
	signal: AbortSignal
	token: () => string
	online: (value: boolean) => void
	changed: () => void
}
type Packet =
	| { kind: 'ready' | 'rejected' }
	| { kind: 'notifications'; id: number; task?: number; comments?: true }
	| { kind: 'connections' | 'timers' }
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
	if (body.action === 'auth.success' && body.success === true) return { kind: 'ready' }
	const data = body.data
	if (!data || typeof data !== 'object' || Array.isArray(data)) return
	if (body.event === notifications && id(data.id)) {
		const task = data.notification?.task?.id
		const notice: Packet = { kind: 'notifications', id: data.id }
		if (taskNotices.has(data.name) && id(task)) {
			notice.task = task
			if (data.name === 'task.comment') notice.comments = true
		}
		return notice
	}
	if (body.event === connections && data.user_id === user) return { kind: 'connections' }
	if (timers.includes(body.event) && data.user_id === user && id(data.id)) return { kind: 'timers' }
}

export function retryDelay(attempt: number, random = Math.random()) {
	return Math.round(Math.min(120_000, 3000 * 2 ** Math.min(6, attempt)) * (0.75 + random / 2))
}

export function observeChanges({ user, cache, signal, token, online, changed }: Listen) {
	if (
		signal.aborted ||
		!id(user) ||
		typeof WebSocket === 'undefined' ||
		!['https:', 'http:'].includes(location.protocol)
	)
		return
	const address = new URL('/api/v2/ws', location.origin)
	address.protocol = location.protocol === 'https:' ? 'wss:' : 'ws:'
	const visible = () => !signal.aborted && !document.hidden && navigator.onLine !== false
	const track = () => modules(cache.getQueryData(['settings', 'capabilities'])).includes('time_tracking')
	const pending = new Set<Topic>(),
		seen = new Set<number>(),
		taskReads = new Set<Query>()
	let socket: WebSocket | undefined
	let reconnect: number | undefined, timeout: number | undefined, debounce: number | undefined
	let authorized = false,
		tracking = false,
		waiting = false,
		dirty = false,
		denied = false,
		gap = false,
		linked = false
	let attempts = 0,
		lastFlush = 0,
		nextProbe = 0
	function invalidate(topic: Topic) {
		pending.add(topic)
		if (debounce !== undefined || !visible()) return
		debounce = window.setTimeout(
			() => {
				debounce = undefined
				if (!visible()) return
				lastFlush = Date.now()
				if (pending.has('notifications')) void cache.invalidateQueries({ queryKey: ['notifications'] })
				for (const query of taskReads)
					if (query.isActive())
						void cache.invalidateQueries({ queryKey: query.queryKey, exact: true, type: 'active' })
				taskReads.clear()
				if (pending.has('connections')) {
					for (const queryKey of [
						['arona', 'settings'],
						['notes', 'models'],
						['notes', 'live-connections'],
					])
						void cache.invalidateQueries({ queryKey })
					changed()
				}
				if (pending.has('timers') && track()) void cache.invalidateQueries({ queryKey: ['time-entries'] })
				pending.clear()
			},
			Math.max(100, Math.min(1500, 1500 + lastFlush - Date.now())),
		)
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
	function send(value: Record<string, string>) {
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
		if (!send({ action: 'auth', token: token() })) return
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
		if (!enabled) pending.delete('timers')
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
				for (const event of [notifications, connections]) if (!send({ action: 'subscribe', event })) return
				authorized = linked = true
				syncTimers()
				if (!authorized) return
				nextProbe = 0
				attempts = 0
				online(true)
				// Don't overlap the first lazy GET. After a gap all active
				// affected queries must reconcile; no writes are replayed.
				if (gap || cache.getQueriesData({ queryKey: ['notifications'] }).some(([, data]) => !!data))
					invalidate('notifications')
				if (gap) {
					invalidate('connections')
					invalidate('timers')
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
			if (value.task) {
				const queries = cache.getQueryCache()
				const task = queries.find({ queryKey: ['task', value.task], exact: true, type: 'active' })
				if (task) taskReads.add(task)
				if (value.comments)
					for (const page of queries.findAll({ queryKey: ['comments', value.task], type: 'active' }))
						taskReads.add(page)
			}
			invalidate('notifications')
		} else if (value.kind === 'connections' || (value.kind === 'timers' && tracking)) invalidate(value.kind)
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
		pending.clear()
		taskReads.clear()
	}
	function resume() {
		if (!visible()) return suspend()
		if (!linked && Date.now() >= nextProbe) attempts = 0
		schedule(350)
	}
	const options = { signal }
	// Instance metadata may arrive after socket authentication.
	const unobserve = cache.getQueryCache().subscribe(({ query }) => {
		if (query.queryKey[0] === 'settings' && query.queryKey[1] === 'capabilities') syncTimers()
	})
	document.addEventListener('visibilitychange', resume, options)
	window.addEventListener('offline', suspend, options)
	window.addEventListener('online', resume, options)
	window.addEventListener('pagehide', suspend, options)
	window.addEventListener('pageshow', resume, options)
	signal.addEventListener(
		'abort',
		() => {
			unobserve()
			close()
			clearTimeout(debounce)
			seen.clear()
			pending.clear()
			taskReads.clear()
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
