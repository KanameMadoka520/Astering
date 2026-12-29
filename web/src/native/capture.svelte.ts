// Adapt Android's stateful recorder without acquiring a second microphone.
// Only the native service writes encrypted pending text. The WebView keeps
// transient status and accepts server-confirmed receipts for the current note.
import { onDestroy } from 'svelte'
import type { Session } from '../core/session'
import { initialDisplay, type capture } from '../notes/capture.svelte'
import { pages, record } from '../notes/api'
import { normalizeReceipt } from '../notes/model'
import {
	onNativeAndroidEvent,
	requestNativeAndroid,
	type NativeOfflineStatus,
	type NativeRecordingSnapshot,
} from './bridge'
import { applies, offline, numberOrZero } from './records'

type Engine = 'online' | 'local'
export function deviceCapture(
	account: Session,
	options: Parameters<typeof capture>[1],
	engine: () => Engine,
) {
	const owner = {
		id: account.user.id!,
		sid: account.deviceSid!,
		note: options.noteID(),
		origin: location.origin,
	}
	const life = new AbortController()
	const signal = AbortSignal.any([life.signal, account.signal])
	const display = $state(initialDisplay())
	const extra = $state({
		engine: 'online' as Engine,
		status: undefined as NativeOfflineStatus | undefined,
		busy: false,
		problem: false,
		unsupported: false,
		infoText: '',
		inference: 0,
		pending: 0,
		restored: false,
	})
	const active = () => !['idle', 'paused'].includes(display.state)
	const valid = () =>
		!signal.aborted &&
		account.deviceSid === owner.sid &&
		owner.note === options.noteID() &&
		location.origin === owner.origin
	const ids = new Set<number>()
	let generation = 0,
		sequence = -1,
		background = false,
		statusEpoch = 0
	let startup: AbortController | undefined
	function commit(segment: unknown, stats: unknown) {
		if (!segment || !stats) return
		try {
			const receipt = normalizeReceipt(
				{ segment, stats } as Parameters<typeof normalizeReceipt>[0],
				owner.note,
			)
			if (ids.has(receipt.segment.id)) return
			if (ids.size >= 128) ids.delete(ids.values().next().value!)
			ids.add(receipt.segment.id)
			options.onSegment(receipt)
		} catch {
			/* A partial or foreign receipt cannot advance the server counters. */
		}
	}
	function receive(row: NativeRecordingSnapshot, startingAt?: number) {
		if (!valid() || !applies(row, owner, sequence, startingAt)) return
		sequence = row.sequence
		background = row.allow_background === true
		extra.engine = row.engine === 'local' ? 'local' : 'online'
		extra.infoText = typeof row.local_text === 'string' ? row.local_text : ''
		extra.inference = numberOrZero(row.inference_ms)
		extra.pending = numberOrZero(row.pending_sync)
		display.state = row.state
		display.error = row.error || ''
		display.partial = row.partial || row.interrupted_partial || ''
		display.model = row.model || ''
		display.endpoint = row.endpoint || ''
		display.elapsed = numberOrZero(row.elapsed)
		display.sentBytes = numberOrZero(row.sent_bytes)
		display.bytesPerSecond = numberOrZero(row.bytes_per_second)
		display.bufferedSeconds = numberOrZero(row.buffered_seconds)
		display.savedSegments = numberOrZero(row.saved_segments)
		display.retryAttempt = numberOrZero(row.retry_attempt)
		display.retryInSeconds = numberOrZero(row.retry_in_seconds)
		display.recoveryWarning = row.incomplete_audio === true
		display.screenAwake = row.screen_awake === true
		if (row.state !== 'recording') display.diagnostics.rms = display.diagnostics.peak = 0
		commit(row.segment, row.stats)
	}
	function update(row: NativeOfflineStatus) {
		if (!valid() || !offline(row, owner)) return false
		extra.status = row
		extra.unsupported = extra.problem = false
		return true
	}
	async function queue(name: 'offlineStatus' | 'syncOffline' | 'clearOffline' = 'offlineStatus') {
		if (!valid() || extra.busy || (name === 'clearOffline' && active())) return
		extra.busy = true
		extra.problem = false
		const run = ++statusEpoch
		try {
			const status = await requestNativeAndroid<NativeOfflineStatus>(
				name,
				name === 'clearOffline' ? { confirm: true } : {},
				20000,
				signal,
			)
			if (run === statusEpoch && !update(status)) throw new Error('protocol')
		} catch (err) {
			if (run !== statusEpoch || !valid()) return
			if (
				name === 'offlineStatus' &&
				err instanceof Error &&
				['unsupported', 'unknown_action', 'unsupported_action'].includes(err.message)
			)
				extra.unsupported = true
			else extra.problem = true
		} finally {
			extra.busy = false
		}
	}
	const off = onNativeAndroidEvent((event) => {
		if (!valid()) return
		if (event.event === 'recording') receive(event.snapshot)
		else if (event.event === 'offline' && event.user_id === owner.id && update(event.status)) {
			statusEpoch++
			if (event.status.ready && event.receipt) commit(event.receipt.segment, event.receipt.stats)
		} else if (
			event.event === 'meter' &&
			display.state === 'recording' &&
			!document.hidden &&
			event.user_id === owner.id &&
			event.sid === owner.sid &&
			event.note_id === owner.note &&
			Number.isFinite(event.rms) &&
			event.rms >= 0 &&
			event.rms <= 1
		) {
			display.diagnostics.captureFrames++
			display.diagnostics.rms = event.rms
			display.diagnostics.peak = Math.max(event.rms, display.diagnostics.peak * 0.96)
		}
	})
	async function reconcile() {
		if (!valid() || document.hidden) return
		const run = generation
		void queue()
		try {
			const snapshot = await requestNativeAndroid<NativeRecordingSnapshot>(
				'recordingStatus',
				{},
				10000,
				signal,
			)
			if (run !== generation || !valid()) return
			receive(snapshot)
			if (active()) extra.restored = true
			if (!active() && snapshot.note_id !== owner.note) return
			for (const queryKey of [record(owner.note), pages(owner.note)])
				void account.cache.invalidateQueries({ queryKey })
		} catch {
			/* No access prompt or recording on mount. */
		}
	}
	function end() {
		return requestNativeAndroid<NativeRecordingSnapshot>(
			'stopRecording',
			{ note_id: owner.note, sid: owner.sid },
			45000,
			account.signal,
		)
	}
	async function start() {
		if (!valid() || active() || document.hidden) return
		const selected = engine()
		if (selected === 'local' && (!extra.status?.ready || extra.status.model_ready === false)) return
		const run = ++generation
		const startingAt = sequence
		const c = new AbortController()
		startup = c
		extra.engine = selected
		extra.infoText = ''
		extra.restored = false
		background = options.allowBackground?.() === true
		Object.assign(display, initialDisplay(), { state: 'permission' })
		try {
			const snapshot = await account.startDeviceNote(
				{
					note_id: owner.note,
					engine: selected,
					connection_id: selected === 'local' ? '' : options.connectionID(),
					connection_version: selected === 'local' ? undefined : options.connectionVersion?.(),
					sample_rate: selected === 'local' ? 16000 : options.sampleRate(),
					language: selected === 'local' ? 'auto' : options.language(),
					allow_background: background,
					keep_awake: !!options.keepAwake?.(),
					timezone: options.timezone?.() || 'UTC',
					append_to_article: !!options.appendToArticle?.(),
				},
				AbortSignal.any([signal, c.signal]),
			)
			if (valid() && generation === run) receive(snapshot, startingAt)
		} catch (error) {
			if (!valid() || generation !== run) return
			const code = error instanceof Error ? error.message : 'network'
			if (code === 'cancelled') {
				display.state = 'idle'
				void queue()
				return
			}
			if (code === 'native_timeout') void end().catch(() => {})
			display.error = code
			display.state = 'paused'
		} finally {
			if (run === generation) startup = undefined
		}
	}
	async function stop() {
		if (!valid() || display.state === 'stopping') return
		const run = ++generation
		startup?.abort()
		display.state = 'stopping'
		try {
			const result = await end()
			if (valid() && run === generation) receive(result)
		} catch {
			if (!valid() || run !== generation) return
			display.error = 'finalize_timeout'
			display.state = 'paused'
			void reconcile()
		}
	}
	document.addEventListener('visibilitychange', reconcile)
	window.addEventListener('focus', reconcile)
	void reconcile()
	onDestroy(() => {
		if (
			valid() &&
			active() &&
			display.state !== 'stopping' &&
			(!background || display.state === 'permission')
		)
			void end().catch(() => {})
		life.abort()
		off()
		document.removeEventListener('visibilitychange', reconcile)
		window.removeEventListener('focus', reconcile)
	})
	return { display, extra, active, start, stop, queue, owner, revoke: () => void stop() }
}
export type DeviceCapture = ReturnType<typeof deviceCapture>
