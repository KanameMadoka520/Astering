import { observe } from './api'
import type { Session } from '../core/session'
import type { Cursor } from './memory'

// The shell loads the stream client only when there are cursors to resume.
// Re-check login and foreground activity after the chunk has loaded.
export function resume(session: Session, active: Map<string, Cursor>, pending: Map<string, Cursor>) {
	if (session.signal.aborted) return
	for (const [id, run] of pending) {
		if (!active.has(id)) observe(session, id, run.turn, run.compact)
	}
}
