import * as api from '@sdk/sdk.gen'
import type { AssistantPreferences, Settings } from '@sdk/types.gen'
import type { Session } from '../core/session'
import { settings } from './api'

export async function readPreferences(session: Session, signal: AbortSignal) {
	const { data } = await api.tcyAiPreferences({ client: session.client, signal })
	await reconcile(session, data)
	return data
}

export async function persist(session: Session, prefs: AssistantPreferences, signal: AbortSignal) {
	const { revision, default_profile, profiles } = prefs
	const { data } = await api.tcyAiSavePreferences({
		client: session.client,
		body: { revision, default_profile, profiles },
		signal,
	})
	await reconcile(session, data)
	return data
}

async function reconcile(session: Session, data: AssistantPreferences) {
	const queryKey = settings(session).queryKey
	await session.cache.cancelQueries({ queryKey })
	session.check()
	// An editor can finish reading or saving after another panel updated the cache.
	// Keep the newest preferences and any unrelated settings.
	session.cache.setQueryData<Settings>(queryKey, (old) =>
		old && (old.preferences?.revision ?? 0) <= (data.revision ?? 0) ? { ...old, preferences: data } : old,
	)
}
