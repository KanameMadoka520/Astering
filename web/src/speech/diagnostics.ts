import { writable, readonly } from 'svelte/store'
import type { Outcome } from './commands'
import type { Session } from '../core/session'
import type { VoiceTrace, TraceResult } from './trace'
import type { Mode, Recognizer } from './record'
import { CommandTrace } from './trace'

// No route, title, raw text, provider response, timestamps or model IDs.
// The closing panel releases its attempt. Only the current login retains
// completed metrics, in memory, until the user clears them or signs out.
const ledgers = new WeakMap<Session, ReturnType<typeof makeLedger>>()
function makeLedger(session: Session) {
	const entries = writable<VoiceTrace[]>([])
	const clear = () => entries.set([])
	session.signal.addEventListener(
		'abort',
		() => {
			clear()
			ledgers.delete(session)
		},
		{ once: true },
	)
	return {
		rows: readonly(entries),
		clear,
		finish(item: CommandTrace | undefined, result: TraceResult, choices?: number) {
			if (!item || session.signal.aborted) return
			const entry = item.finish(result, performance.now(), choices)
			entries.update((rows) => [entry, ...rows.slice(0, 11)])
		},
	}
}
export function activityLog(session: Session) {
	let log = ledgers.get(session)
	if (!log) {
		log = makeLedger(session)
		ledgers.set(session, log)
	}
	return log
}
export function traceFor(mode: Mode, recognizer?: Recognizer) {
	return new CommandTrace(
		recognizer ? recognizer.engine || 'personal' : 'typed',
		mode === 'once' ? 'single' : mode,
	)
}
export function feedback(rows: VoiceTrace[]) {
	return JSON.stringify({ format: 'astering-voice-1', attempts: rows }, null, 2)
}

export const resultFor: Record<Outcome['kind'], TraceResult> = {
	opened: 'done',
	already: 'done',
	returned: 'done',
	forwarded: 'done',
	moved: 'done',
	settings: 'done',
	cancel: 'cancelled',
	declined: 'cancelled',
	options: 'choose',
	unsupported: 'miss',
	stayed: 'review',
	blocked: 'unsafe',
	clarify: 'ambiguous',
	restate: 'ambiguous',
	invalidDate: 'miss',
	noMatch: 'miss',
	noHistory: 'miss',
}
