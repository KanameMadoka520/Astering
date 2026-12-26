import type { Session } from '../core/session'
import type { Mode } from './record'
type Local = { mode: Mode; source?: string; profile?: string; narrate: boolean }
const local = new WeakMap<Session, Partial<Record<'command' | 'dictation', Local>>>()
// Only retain selections while this exact account session is active. A changed
// default or revoked grant must never silently redirect the next utterance.
export function preferences(session: Session, dictation: boolean): Local {
	let settings = local.get(session)
	if (!settings) {
		settings = {}
		local.set(session, settings)
	}
	return (settings[dictation ? 'dictation' : 'command'] ??= { mode: 'once', narrate: false })
}
