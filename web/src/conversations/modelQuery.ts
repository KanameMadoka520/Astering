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
		gcTime: 30000,
		staleTime: 20000,
	}
}
