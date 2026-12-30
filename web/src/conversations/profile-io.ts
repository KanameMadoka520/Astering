import * as api from '@sdk/sdk.gen'
import type { AssistantPreferences, Settings } from '@sdk/types.gen'
import type { Session } from '../core/session'
import { settingsKey } from './modelQuery'

export async function readPreferences(session: Session, signal: AbortSignal) {
	const { data } = await api.tcyAiPreferences({ client: session.client, signal })
	reconcile(session, data)
	return data
}

export async function persist(session: Session, prefs: AssistantPreferences, signal: AbortSignal) {
	const { revision, default_profile, profiles } = prefs
	const { data } = await api.tcyAiSavePreferences({
		client: session.client,
		body: { revision, default_profile, profiles },
		signal,
	})
	reconcile(session, data)
	return data
}

function reconcile(session: Session, data: AssistantPreferences) {
	session.check()
	const cache = session.cache
	const apply = () => {
		cache.setQueryData<Settings>(settingsKey, (old) =>
			old && (old.preferences?.revision ?? -1) < (data.revision ?? 0)
				? { ...old, preferences: data }
				: undefined,
		)
	}
	const query = cache.getQueryCache().find({ queryKey: settingsKey })
	if (query?.state.data === undefined && query?.promise) {
		// Avoid publishing a partial model directory while the first read is pending.
		void query.promise.then(
			() => {
				if (!session.signal.aborted && cache.getQueryCache().get(query.queryHash) === query) apply()
			},
			() => undefined,
		)
	} else apply()
}
