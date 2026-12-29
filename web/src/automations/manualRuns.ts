import { SvelteMap } from 'svelte/reactivity'
import type { Session } from '../core/session'

// A response can disappear after the server has committed the run. Keep
// just the request identity for this signed-in session across route changes.
// The server decides whether to return the prior receipt or start the job.
type Attempt = Readonly<{ request: string; revision: number | undefined }>
const attempts = new WeakMap<Session, SvelteMap<string, Attempt>>()

export function manualRuns(session: Session) {
	let pending = attempts.get(session)
	if (!pending) {
		const entries = new SvelteMap<string, Attempt>()
		session.signal.addEventListener('abort', () => entries.clear(), { once: true })
		attempts.set(session, entries)
		pending = entries
	}
	return pending
}

export function beginRun(session: Session, id: string, revision?: number) {
	session.check()
	const pending = manualRuns(session)
	const prior = pending.get(id)
	if (prior) return prior
	const attempt = { request: crypto.randomUUID(), revision }
	pending.set(id, attempt)
	return attempt
}

export function settleRun(session: Session, id: string, attempt: Attempt) {
	const pending = attempts.get(session)
	if (pending?.get(id) === attempt) pending.delete(id)
}
