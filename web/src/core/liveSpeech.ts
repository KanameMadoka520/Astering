import type { QueryFunctionContext } from '@tanstack/svelte-query'
import { notesLiveConnections } from '@sdk/sdk.gen'
import type { LiveNoteConnection } from '@sdk/types.gen'
import type { Session } from './session'

// Both screens use the same permission-filtered list. A protocol name alone
// cannot tell us whether this account can dictate into Notes.
export const liveSpeechKey = ['notes', 'live-connections'] as const
export function liveSpeechQuery(session: Session) {
	return {
		queryKey: liveSpeechKey,
		gcTime: 0,
		refetchOnWindowFocus: 'always' as const,
		queryFn: async ({ signal }: QueryFunctionContext<typeof liveSpeechKey>) => {
			const { data } = await notesLiveConnections({ client: session.client, signal })
			session.check()
			const rows: (LiveNoteConnection & { connection_version?: string })[] = data ?? []
			return rows.filter((c) => c.id && [16000, 24000].includes(c.sample_rate))
		},
	}
}
