import type { NativeRecordingSnapshot, NativeOfflineStatus } from './bridge'
import type { LiveRecordingState } from '../notes/capture.svelte'
const phases: Set<LiveRecordingState> = new Set([
	'idle',
	'permission',
	'recording',
	'connecting',
	'reconnecting',
	'stopping',
	'paused',
])
export type Owner = { origin: string; sid: string; id: number; note: number }
export type Page = {
	status: NativeOfflineStatus
	entries: { note_id: number; text: string; client_id: string; captured_at?: string }[]
	next_cursor?: string
	has_more: boolean
}
export function currentRecording(
	value: NativeRecordingSnapshot,
	owner: Omit<Owner, 'note'>,
	sequence: number,
	startingAt?: number,
): value is NativeRecordingSnapshot & { state: LiveRecordingState } {
	return (
		!!value &&
		(value.server_origin === undefined || value.server_origin === owner.origin) &&
		value.user_id === owner.id &&
		Number.isSafeInteger(value.note_id) &&
		(value.note_id > 0 || (value.note_id === 0 && value.state === 'idle')) &&
		value.sid === owner.sid &&
		Number.isSafeInteger(value.sequence) &&
		value.sequence >= 0 &&
		// .78 echoes the current sequence when acknowledging a launch. Only
		// this request's connecting reply may reuse it, before any newer event.
		(value.sequence > sequence ||
			(startingAt === sequence && value.sequence === sequence && value.state === 'connecting')) &&
		phases.has(value.state as LiveRecordingState)
	)
}
export function applies(
	value: NativeRecordingSnapshot,
	owner: Owner,
	sequence: number,
	startingAt?: number,
): value is NativeRecordingSnapshot & { state: LiveRecordingState } {
	return currentRecording(value, owner, sequence, startingAt) && value.note_id === owner.note
}
export function numberOrZero(n: unknown) {
	return typeof n === 'number' && Number.isFinite(n) && n >= 0 ? n : 0
}
export function offline(value: NativeOfflineStatus, owner: Owner) {
	return (
		!!value &&
		value.user_id === owner.id &&
		value.available === true &&
		typeof value.ready === 'boolean' &&
		value.engine === 'local' &&
		value.sample_rate === 16000 &&
		(value.server_origin === undefined || value.server_origin === owner.origin) &&
		Number.isSafeInteger(value.pending_count) &&
		value.pending_count >= 0 &&
		Number.isSafeInteger(value.pending_bytes) &&
		value.pending_bytes >= 0 &&
		(value.ready || (!value.pending_count && !value.pending_bytes))
	)
}
export function pageValid(value: Page, owner: Owner) {
	return (
		!!value &&
		offline(value.status, owner) &&
		value.status.ready &&
		Array.isArray(value.entries) &&
		value.entries.length <= 50 &&
		value.entries.every(
			(row) =>
				row &&
				Number.isSafeInteger(row.note_id) &&
				row.note_id > 0 &&
				typeof row.text === 'string' &&
				typeof row.client_id === 'string' &&
				/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(row.client_id),
		) &&
		(!value.has_more ||
			(typeof value.next_cursor === 'string' && !!value.next_cursor && value.next_cursor.length < 300))
	)
}
