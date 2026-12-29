import { info } from '@sdk/sdk.gen'
import type { Session } from './session'

export const instanceKey = ['settings', 'capabilities'] as const

export function instanceQuery(session: Session) {
	return {
		queryKey: instanceKey,
		staleTime: 60_000,
		retry: false,
		queryFn: async ({ signal }: { signal: AbortSignal }) =>
			(await info({ client: session.client, signal, cache: 'no-store' })).data,
	}
}

/** Reuse the current account's /info request unless confirming an earlier submission. */
export async function instanceInfo(session: Session, fresh = false) {
	const options = instanceQuery(session)
	// A pending query may have started before the first write or a server rollback.
	// An explicit confirmation must not join that request, even with staleTime: 0.
	const data = fresh
		? await options.queryFn({ signal: session.signal })
		: await session.cache.fetchQuery(options)
	session.check()
	return data
}

export async function supportsCreationReceipt(
	session: Session,
	feature: 'task_creation_receipts' | 'automation_creation_receipts',
	fresh: boolean,
) {
	const data = await instanceInfo(session, fresh)
	const flags = data as Record<string, unknown>
	return flags.creation_receipt_paths === true && flags[feature] === true
}
