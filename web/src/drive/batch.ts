import type { Session } from '../core/session'
import { batchBody, batchEntries, failure, type Action, type Entry, type Reason } from './model'
import { guard, references, save } from './service'

export type Step =
	'pending' | 'ready' | 'checking' | 'sending' | 'ok' | 'protected' | 'failed' | 'unknown' | 'skipped'
export type Result = { step: Step; reason?: Reason; count?: number }
type Report = (i: number, result: Result) => void
export async function inspect(session: Session, signal: AbortSignal, rows: Entry[], report: Report) {
	const ready: number[] = []
	for (const [i, item] of rows.entries()) {
		guard(session, signal)
		report(i, { step: 'checking' })
		try {
			const uses = await references(session, item.file_id, signal)
			guard(session, signal)
			if (uses.length) report(i, { step: 'protected', count: uses.length, reason: 'drive_in_use' })
			else {
				report(i, { step: 'ready' })
				ready.push(i)
			}
		} catch {
			guard(session, signal)
			report(i, { step: 'protected', reason: 'verify' })
		}
	}
	return ready
}
export async function perform(
	session: Session,
	signal: AbortSignal,
	rows: Entry[],
	ready: number[],
	action: Action,
	category: string,
	report: Report,
) {
	const jobs = batchEntries(rows)
	const bodies = jobs.map((item) => batchBody(item, action, category))
	for (const i of ready) {
		guard(session, signal)
		report(i, { step: 'sending' })
		try {
			await save(session, jobs[i], bodies[i], signal)
			guard(session, signal)
			report(i, { step: 'ok' })
		} catch (error) {
			guard(session, signal)
			const reason = failure(error)
			const step =
				reason === 'unknown'
					? 'unknown'
					: reason === 'drive_confirm' || reason === 'drive_in_use'
						? 'protected'
						: 'failed'
			report(i, { step, reason })
		}
	}
}
