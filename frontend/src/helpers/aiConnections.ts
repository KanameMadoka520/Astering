import type {SharedConnection} from '@/client/generated'
import type {AIConnection, AISettings} from '@/client/queries/tcyAi'

export type ConnectionRole = 'assistant' | 'cleanup' | 'transcription'

// Selectors should never hand a shared entry to a connection editor or save payload.
export type ConnectionChoice = Pick<AIConnection, 'id' | 'kind' | 'name' | 'model' | 'resolved'
	| 'non_streaming' | 'disable_auto_compact' | 'input_types' | 'speech'>
	& Pick<SharedConnection, 'protocol' | 'web_search_protocol'>
	& Partial<Pick<SharedConnection, 'shared_by' | 'allow_automations' | 'expires_at' | 'host'>>

export function connectionChoices(settings?: AISettings): readonly ConnectionChoice[] {
	const personal = settings?.connections ?? []
	const shared = settings?.shared_connections
	return shared?.length ? [...personal, ...shared] : personal
}

export function sharedReference(id?: string) {
	return /^shared-[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(id ?? '')
}

export function connectionLabel(choice: Pick<ConnectionChoice, 'name' | 'shared_by'>) {
	return choice.shared_by ? `${choice.name} · @${choice.shared_by}` : choice.name
}

export function unavailableRoles(settings: AISettings) {
	const current = new Set(settings.shared_connections?.map(c => c.id))
	return (['assistant', 'transcription', 'cleanup'] as const)
		.filter(role => sharedReference(settings[role]) && !current.has(settings[role]))
}
