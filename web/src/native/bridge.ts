import { accepts, destination, identity } from './routing'
import { currentRecording } from './records'
import type { QueryClient } from '@tanstack/svelte-query'
type NativeBridge = {
	postMessage: (message: string) => void
	onmessage?: (event: { data: string }) => void
}

export type NativeClientInfo = {
	version_name: string
	version_code: number
	capabilities: {
		clientSettings: true
		deviceNotifications?: true
		speechPlayback?: true
		saveDocument?: true
	}
}

export type NativeRecordingSnapshot = {
	user_id: number
	server_origin?: string
	sid: string
	note_id: number
	sequence: number
	allow_background: boolean
	state: string
	partial?: string
	elapsed?: number
	sent_bytes?: number
	bytes_per_second?: number
	buffered_seconds?: number
	saved_segments?: number
	model?: string
	endpoint?: string
	error?: string
	detail?: string
	screen_awake?: boolean
	segment?: unknown
	stats?: unknown
	engine?: 'online' | 'local'
	local_text?: string
	local_client_id?: string
	pending_sync?: number
	inference_ms?: number
	incomplete_audio?: boolean
	interrupted_partial?: string
	retry_attempt?: number
	retry_in_seconds?: number
}

export type NativeOfflineStatus = {
	available: boolean
	server_origin?: string
	ready: boolean
	model_ready?: boolean
	engine: 'local'
	model_id: string
	model: string
	bytes: number
	sample_rate: number
	pending_count: number
	pending_bytes: number
	max_pending_count: number
	max_pending_bytes: number
	audio_persisted: boolean
	sync_error?: string
	user_id: number
}

export type NativeAndroidEvent =
	| { event: 'token'; token: string; server_origin?: string }
	| { event: 'recording'; snapshot: NativeRecordingSnapshot }
	| { event: 'meter'; note_id: number; user_id: number; sid: string; rms: number }
	| { event: 'openNote'; note_id: number; user_id: number; sid: string; server_origin?: string }
	| { event: 'openNotification'; user_id: number; sid: string; server_origin: string; target: unknown }
	| {
			event: 'offline'
			user_id: number
			server_origin?: string
			status: NativeOfflineStatus
			receipt?: { segment: unknown; stats: unknown }
	  }

// Wire format shared with Android 2.7.1-aster.78 MainActivity. API clients in
// web/src/core/session.ts are fixed to this origin's /api/v2.
declare global {
	interface Window {
		AsteringNative?: NativeBridge
	}
}
const actions = [
	'session',
	'clearSession',
	'clientInfo',
	'openClientSettings',
	'saveDocumentStart',
	'saveDocumentChunk',
	'saveDocumentFinish',
	'saveDocumentCancel',
	'refresh',
	'speak',
	'stopSpeech',
	'notificationsReadChanged',
	'offlineStatus',
	'listOffline',
	'syncOffline',
	'clearOffline',
	'recordingStatus',
	'startRecording',
	'stopRecording',
] as const
type Action = (typeof actions)[number]
const events = new Set(['token', 'recording', 'meter', 'openNote', 'openNotification', 'offline'])
type Handler = (event: NativeAndroidEvent) => void
const handlers = new Set<Handler>()
// The Android recording service can outlive a notes route. Keep one session-
// scoped reading of the lease so app-wide speech need not open another mic.
type RecordingLease = {
	update: (value: NativeRecordingSnapshot, startingAt?: number) => void
	busy: boolean
	sequence: number
}
let recordingLease: RecordingLease | undefined
export const deviceMicrophoneInUse = () => recordingLease?.busy === true
let tokenListener: ((token: string) => void) | undefined
type Pending = { respond: (data: Record<string, unknown>) => void; cancel: () => void }
const pending = new Map<string, Pending>()
let current: NativeBridge | undefined,
	origin = ''
let info: Promise<NativeClientInfo | null> | undefined

/** Never send native commands from a frame or from an insecure/ambiguous origin. */
export function allowed(page: string, root: string, api: string, topLevel: boolean) {
	if (!topLevel) return false
	try {
		const url = new URL(page)
		return (
			url.protocol === 'https:' &&
			url.origin === root &&
			!url.username &&
			!url.password &&
			api === root + '/api/v2'
		)
	} catch {
		return false
	}
}
function device() {
	try {
		const root = window.location.origin
		const bridge = window.AsteringNative
		if (
			typeof bridge?.postMessage === 'function' &&
			allowed(window.location.href, root, root + '/api/v2', window === window.top)
		)
			return bridge
	} catch {
		/* An older WebView may not expose this capability. */
	}
}
export const isNativeAndroid = () => !!device()
function target() {
	const chosen = device()
	if (!chosen) return
	if (current === chosen && origin === location.origin) return chosen
	if (current) current.onmessage = undefined
	for (const entry of pending.values()) entry.cancel()
	current = chosen
	origin = location.origin
	info = undefined
	chosen.onmessage = ({ data }) => {
		if (
			chosen !== current ||
			chosen !== device() ||
			origin !== location.origin ||
			typeof data !== 'string' ||
			data.length > 256 * 1024
		)
			return
		let value: Record<string, unknown>
		try {
			value = JSON.parse(data)
		} catch {
			return
		}
		if (!value || typeof value !== 'object') return
		if (value.server_origin !== undefined && value.server_origin !== origin) return
		if (typeof value.id === 'string') {
			pending.get(value.id)?.respond(value)
			return
		}
		if (typeof value.event !== 'string' || !events.has(value.event)) return
		if (value.event === 'token') {
			if (typeof value.token === 'string') tokenListener?.(value.token)
			return
		}
		for (const handler of [...handlers]) {
			try {
				handler(value as NativeAndroidEvent)
			} catch {
				/* Isolate a detached observer. */
			}
		}
	}
	return chosen
}
export function onNativeAndroidEvent(handler: Handler) {
	if (!target()) return () => {}
	handlers.add(handler)
	return () => {
		handlers.delete(handler)
	}
}
export function requestNativeAndroid<T>(
	action: Action,
	data: Record<string, unknown> = {},
	timeout = 20_000,
	signal?: AbortSignal,
): Promise<T> {
	const bridge = target()
	if (!bridge || !actions.includes(action)) return Promise.reject(new Error('native_unavailable'))
	if (signal?.aborted) return Promise.reject(signal.reason)
	if (action === 'clearSession') {
		info = undefined
		for (const entry of pending.values()) entry.cancel()
	}
	if (
		pending.size >= 32 ||
		(pending.size >= 28 &&
			!['refresh', 'stopRecording', 'stopSpeech', 'clearSession', 'saveDocumentCancel'].includes(action))
	)
		return Promise.reject(new Error('native_busy'))
	return new Promise<T>((resolve, reject) => {
		const id = crypto.randomUUID()
		const startingAt = action === 'startRecording' ? recordingLease?.sequence : undefined
		const timer = setTimeout(() => rejectOnce('native_timeout'), timeout)
		function remove() {
			clearTimeout(timer)
			signal?.removeEventListener('abort', cancel)
			return pending.delete(id)
		}
		function rejectOnce(message: string) {
			if (remove()) reject(new Error(message))
		}
		function cancel() {
			rejectOnce('session_changed')
		}
		pending.set(id, {
			cancel,
			respond: (message) => {
				if (!remove()) return
				if (message.ok === true) {
					if (action === 'recordingStatus' || action === 'startRecording' || action === 'stopRecording')
						recordingLease?.update(message.result as NativeRecordingSnapshot, startingAt)
					resolve(message.result as T)
				} else
					reject(
						new Error(
							typeof message.error === 'string' && /^[a-z_]{1,60}$/.test(message.error)
								? message.error
								: 'native_error',
						),
					)
			},
		})
		signal?.addEventListener('abort', cancel, { once: true })
		try {
			bridge.postMessage(JSON.stringify(action === 'clearSession' ? { id, action } : { ...data, id, action }))
		} catch {
			rejectOnce('native_unavailable')
		}
	})
}
export function getNativeAndroidClientInfo() {
	const bridge = target()
	if (!bridge) return Promise.resolve(null)
	return (info ??= requestNativeAndroid<NativeClientInfo>('clientInfo', {}, 5000)
		.then((value) => {
			if (
				bridge !== device() ||
				!value ||
				value.capabilities?.clientSettings !== true ||
				typeof value.version_name !== 'string' ||
				!value.version_name ||
				value.version_name.length > 120 ||
				!Number.isSafeInteger(value.version_code) ||
				value.version_code <= 0
			)
				return null
			return {
				version_name: value.version_name,
				version_code: value.version_code,
				capabilities: {
					clientSettings: true as const,
					...(value.capabilities.deviceNotifications === true ? { deviceNotifications: true as const } : {}),
					...(value.capabilities.speechPlayback === true ? { speechPlayback: true as const } : {}),
					...(value.capabilities.saveDocument === true ? { saveDocument: true as const } : {}),
				},
			}
		})
		.catch(() => null))
}
export async function openNativeAndroidClientSettings() {
	const bridge = target()
	if (!bridge || !(await getNativeAndroidClientInfo()) || bridge !== device())
		throw new Error('native_unavailable')
	await requestNativeAndroid('openClientSettings')
}

export function forgetDevice() {
	if (isNativeAndroid()) void requestNativeAndroid('clearSession').catch(() => {})
}

export function bindDevice(
	api: string,
	uid: number,
	signal: AbortSignal,
	cache: QueryClient,
	route: (url: string) => void,
	get: () => string,
	set: (value: string) => void,
) {
	if (
		signal.aborted ||
		!isNativeAndroid() ||
		!allowed(location.href, location.origin, api, window === window.top)
	)
		return
	const owner = identity(get())
	if (!owner || owner.id !== uid) return
	const origin = location.origin
	const connected = device()
	const active = () => !signal.aborted && origin === location.origin && device() === connected
	function replace(next: string) {
		const before = identity(get()),
			after = identity(next)
		if (
			!active() ||
			!before ||
			!after ||
			before.id !== owner?.id ||
			before.sid !== owner.sid ||
			!accepts(before, after)
		)
			return false
		set(next)
		return true
	}
	tokenListener = replace
	const member = { id: uid, sid: owner.sid, origin }
	const lease: RecordingLease = {
		busy: false,
		sequence: -1,
		update(value, startingAt) {
			if (!active() || !currentRecording(value, member, lease.sequence, startingAt)) return
			lease.sequence = value.sequence
			lease.busy = ['permission', 'recording', 'connecting', 'reconnecting', 'stopping'].includes(value.state)
		},
	}
	recordingLease = lease
	const stop = onNativeAndroidEvent((event) => {
		if (!active()) return
		if (event.event === 'recording') lease.update(event.snapshot)
		const path = destination(event, owner.id, owner.sid, origin)
		if (path) route(path)
	})
	// Only changes to relevant data can ask native for a background resync.
	// Never provide notification text, targets or credentials to this command.
	const groups = new Set([
		'notifications',
		'tasks',
		'projects',
		'calendar-tasks',
		'automations',
		'task-routine',
		'kanban',
		'board',
		'upcoming',
		'views',
	])
	let timer: ReturnType<typeof setTimeout> | undefined
	let notified = 0
	const unobserve = cache.getQueryCache().subscribe((event) => {
		if (
			!active() ||
			timer ||
			event.type !== 'updated' ||
			!['success', 'invalidate'].includes(event.action.type) ||
			!groups.has(String(event.query.queryKey[0]))
		)
			return
		timer = setTimeout(
			async () => {
				const details = await getNativeAndroidClientInfo()
				timer = undefined
				if (!active() || !details?.capabilities.deviceNotifications) return
				notified = Date.now()
				void requestNativeAndroid('notificationsReadChanged', {}, 10000, signal).catch(() => {})
			},
			Math.max(1500, 30000 + notified - Date.now()),
		)
	})
	signal.addEventListener(
		'abort',
		() => {
			clearTimeout(timer)
			unobserve()
			stop()
			if (recordingLease === lease) recordingLease = undefined
			if (tokenListener === replace) {
				tokenListener = undefined
				if (device() === connected) forgetDevice()
			}
		},
		{ once: true },
	)
	const accepted = requestNativeAndroid<{ user_id: number; sid: string }>(
		'session',
		{ token: get() },
		20000,
		signal,
	).then(
		(result) => active() && result?.user_id === uid && result?.sid === owner.sid,
		() => false,
	)
	void accepted.then((ok) => {
		if (ok && active()) void requestNativeAndroid('recordingStatus', {}, 10000, signal).catch(() => {})
	})
	return {
		sid: owner.sid,
		async record(data: NoteCommand, life: AbortSignal) {
			if (!(await accepted) || !active() || life.aborted || document.hidden)
				throw new Error('foreground_required')
			return requestNativeAndroid<NativeRecordingSnapshot>(
				'startRecording',
				{ ...data, token: get() },
				120000,
				AbortSignal.any([signal, life]),
			)
		},
		async refresh() {
			if (!(await accepted) || !active()) throw new Error('native_unavailable')
			const response = await requestNativeAndroid<{ token: string }>(
				'refresh',
				{ token: get() },
				20000,
				signal,
			)
			if (!active()) throw new Error('session_changed')
			const token = identity(response?.token)
			if (!token || token.id !== owner.id || token.sid !== owner.sid) throw new Error('authentication')
			replace(response.token)
		},
	}
}

export type NoteCommand = {
	note_id: number
	engine: 'online' | 'local'
	connection_id: string
	connection_version?: string
	sample_rate: number
	language: string
	allow_background: boolean
	keep_awake: boolean
	timezone: string
	append_to_article: boolean
}
