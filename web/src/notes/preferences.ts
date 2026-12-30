import { patchUserSettingsRead, userSettingsRead } from '@sdk/sdk.gen'
import type { JsonPatchOp, LiveNoteConnection } from '@sdk/types.gen'
import type { Session } from '../core/session'
import { speechReference } from '../speech/binding'
import { zoneFor } from '../history/dates'

export const key = ['notes', 'preferences'] as const
export interface Preferences {
	live_notes_timezone: string
	live_notes_keep_awake: boolean
	live_notes_allow_background: boolean
	live_notes_auto_append: boolean
	live_notes_engine: 'online' | 'local'
}
export function normalize(raw: unknown, zone?: string): Preferences {
	const fields = (raw ?? {}) as Partial<Preferences>
	return {
		live_notes_timezone: zoneFor(fields.live_notes_timezone || zone),
		live_notes_keep_awake: fields.live_notes_keep_awake === true,
		live_notes_allow_background: fields.live_notes_allow_background === true,
		live_notes_auto_append: fields.live_notes_auto_append === true,
		live_notes_engine: fields.live_notes_engine === 'local' ? 'local' : 'online',
	}
}
export function preferenceQuery(session: Session) {
	return {
		queryKey: key,
		queryFn: async ({ signal }: { signal: AbortSignal }) => {
			const { data } = await userSettingsRead({ client: session.client, signal })
			session.check()
			return normalize(data.frontend_settings, data.timezone)
		},
	}
}
export async function persist(session: Session, patch: Partial<Preferences>, signal: AbortSignal) {
	// The .81 SDK exposes JSON Patch only. Its merge-patch media type takes
	// an object. Never replace the entire settings document with stale fields.
	const { response, error } = await patchUserSettingsRead({
		client: session.client,
		signal,
		throwOnError: false,
		headers: { 'Content-Type': 'application/merge-patch+json' },
		body: { frontend_settings: patch } as unknown as JsonPatchOp[],
	})
	signal.throwIfAborted()
	session.check()
	if (response?.status !== 304 && (error || !response?.ok)) throw new Error('Settings not saved')
	await session.cache.cancelQueries({ queryKey: key })
	session.check()
	session.cache.setQueryData<Preferences>(key, (old) => ({
		...(old ?? normalize(session.user.settings?.frontend_settings, session.user.settings?.timezone)),
		...patch,
	}))
}

type LiveSource = Pick<LiveNoteConnection, 'id' | 'default' | 'shared_by'> & { connection_version?: string }
export type RecordingSource = { id: string; version?: string; saved?: unknown }

// Only a first visit with no saved choice may use a default. During capture
// the original selection remains the reference for detecting revocation.
export function recordingSource(
	list: LiveSource[] | undefined,
	saved: unknown,
	previous: RecordingSource | undefined,
	active: boolean,
): RecordingSource | undefined {
	if (active || !list || (previous && previous.saved === saved)) return previous
	const row =
		saved === undefined
			? list.find((c) => c.default) || list.find((c) => !c.shared_by)
			: list.find((c) => speechReference(c.id, c.connection_version) === saved)
	return { id: row?.id ?? '', version: row?.connection_version, saved }
}
