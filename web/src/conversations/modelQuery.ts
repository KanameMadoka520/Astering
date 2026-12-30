import { replaceEqualDeep } from '@tanstack/svelte-query'
import type { Settings } from '@sdk/types.gen'
import * as sdk from '@sdk/sdk.gen'
import type { Session } from '../core/session'
import { versioned } from './precondition'

// Shared by the composer and the settings editor. Both must observe
// the same versioned snapshot before applying a profile or saving edits.
export const settingsKey = ['arona', 'settings'] as const

export function settings(session: Session) {
	return {
		queryKey: settingsKey,
		queryFn: async ({ signal }: { signal: AbortSignal }) => {
			const { data, response } = await sdk.tcyAiSettings({
				client: session.client,
				signal: AbortSignal.any([signal, session.signal]),
			})
			session.check()
			return versioned(data, response)
		},
		// Model settings and scenarios have independent revisions. A slower directory read
		// can still update the connections without rolling back an accepted scenario save.
		structuralSharing(previous: unknown, incoming: unknown) {
			const prior = (previous as Settings | undefined)?.preferences
			const next = incoming as Settings
			return replaceEqualDeep(
				previous,
				(prior?.revision ?? 0) > (next.preferences?.revision ?? 0) ? { ...next, preferences: prior } : next,
			)
		},
		gcTime: 30000,
		staleTime: 20000,
	}
}
