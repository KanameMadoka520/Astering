import { tcyAiConversationsSteer } from '@sdk/sdk.gen'
import type { Conversation } from '@sdk/types.gen'
import { Failure, type Session } from '../core/session'
import { received, withSteering, type Delivery } from './steering.svelte'
import { record } from './api'

function code(error: unknown) {
	return error instanceof Failure ? error.status : 0
}
const denied = (error: unknown) => [401, 403, 404].includes(code(error))

// Keep only the identity and original chat here. Queued work must not close
// over a component that can unmount or move to another conversation.
export function deliver(session: Session, id: string): Delivery {
	const { queryKey, queryFn } = record(session, id)
	return async (instruction, signal) => {
		const stop = AbortSignal.any([session.signal, signal])
		const deadline = (ms: number) => AbortSignal.any([stop, AbortSignal.timeout(ms)])
		function accepted(data?: Conversation) {
			if (data?.id !== id) return false
			const receipt = data.turns?.find((turn) => turn.id === instruction.turn_id)
			if (!receipt || !received(receipt, instruction)) return false
			// Don't replace streamed output, completed status or later turns
			// with a response that was already stale when it reached us.
			session.cache.setQueryData<Conversation>(queryKey, (old) => {
				if (!old || old.id !== id || !old.turns) return old
				const turns = old.turns.map((t) => (t.id === receipt.id ? withSteering(t, receipt) : t))
				return { ...old, turns }
			})
			return true
		}
		try {
			stop.throwIfAborted()
			const { data } = await tcyAiConversationsSteer({
				client: session.client,
				signal: deadline(30000),
				path: { id },
				body: instruction,
			})
			stop.throwIfAborted()
			if (accepted(data)) return 'accepted'
		} catch (error) {
			if (stop.aborted || denied(error)) return 'lost_access'
			if ([400, 409, 413, 422].includes(code(error))) return 'refused'
		}
		if (accepted(session.cache.getQueryData<Conversation>(queryKey))) return 'accepted'
		// Once only, read back a possible lost acknowledgement. Don't retry a
		// mutation on a transport error. A user retry reuses this exact ID.
		try {
			const data = await queryFn({ signal: deadline(12000) })
			stop.throwIfAborted()
			if (accepted(data)) return 'accepted'
			const active = data.turns?.at(-1)
			if (active?.id !== instruction.turn_id || active.status !== 'running') return 'refused'
		} catch (error) {
			if (stop.aborted || denied(error)) return 'lost_access'
		}
		return 'unknown'
	}
}
