import { saveChatProfile } from '../core/chatProfiles'
import type { Session } from '../core/session'
import { create } from './api'
import { composition } from './composition.svelte'
import { isConversationId } from './identifier'
import { chatOnly } from './live'

export async function newWellnessChat(
	session: Session,
	day: string,
	connection: string,
	revision: number,
	zh: boolean,
	active: () => boolean,
) {
	if (!active() || !connection || session.guest || session.signal.aborted) return
	const name = zh ? '休养生息' : 'Wellness'
	const id = await create(session, name + ' · ' + day)
	if (!isConversationId(id)) throw new Error('invalid_conversation')
	// As with a temporary composer profile, reloading cannot restore write permission.
	await saveChatProfile(session, id, false)
	if (!active() || session.signal.aborted) return
	const draft = composition(session, id)
	if (!draft.empty) throw new Error('draft_changed')
	draft.preset = 'plan'
	draft.profileRevision = revision
	draft.applied = {
		id: draft.preset,
		name,
		options: {
			...chatOnly(zh).options,
			mode: 'write',
			approval: 'review',
			connection_id: connection,
			tool_modules: { project_tasks: 'off', notes: 'off', compass: 'off', wellness: 'write' },
		},
	}
	draft.text = zh ? `请帮我记录 ${day} 的打卡，` : `Please log this for ${day}. `
	return id
}
