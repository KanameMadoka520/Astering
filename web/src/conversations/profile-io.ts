import * as api from '@sdk/sdk.gen'
import type { AssistantPreferences, Settings } from '@sdk/types.gen'
import type { Session } from '../core/session'
import { settings } from './api'
export async function persist(session: Session, prefs: AssistantPreferences, signal: AbortSignal) {
	const { revision, default_profile, profiles } = prefs
	const { data } = await api.tcyAiSavePreferences({
		client: session.client,
		body: { revision, default_profile, profiles },
		signal,
	})
	const queryKey = settings(session).queryKey
	await session.cache.cancelQueries({ queryKey })
	session.check()
	// The API has already committed. Do not mask newer state if another
	// same-session panel saved in the meantime, or erase unrelated settings.
	session.cache.setQueryData<Settings>(queryKey, (old) =>
		old && (old.preferences?.revision ?? 0) <= (data.revision ?? 0) ? { ...old, preferences: data } : old,
	)
	return data
}
