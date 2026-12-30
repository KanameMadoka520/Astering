import type { ChatTurn, Conversation, McpConnection, Settings } from '@sdk/types.gen'

export type StopTarget =
	| { running: { id: string; execution: string } }
	| { compact: string }
	| { paused: { id: string; status: 'awaiting_approval' | 'awaiting_input' | 'paused'; finished?: string } }

// Take a value snapshot before a partial conversation is expanded or the
// network yields. A subsequent refresh must never retarget the click.
export function stopTarget(chat: Conversation): StopTarget | undefined {
	if (chat.compacting) {
		const started = chat.compact_progress?.started
		return started ? { compact: started } : undefined
	}
	const turn = chat.turns?.at(-1)
	if (!turn?.id) return
	const { id, status, finished } = turn
	if (status === 'running') {
		const execution = (turn as ChatTurn & { execution_id?: string }).execution_id
		return execution ? { running: { id, execution } } : undefined
	}
	if (status === 'awaiting_approval' || status === 'awaiting_input' || status === 'paused')
		return { paused: { id, status, finished } }
}

// A private UI field, retained by TanStack structural sharing. The model
// configuration version is an opaque public revision, never an API key.
// Save callers always serialize explicit writable DTOs.
type Versioned = Settings & { settingsVersion?: string }
export function versioned(data: Settings, response: Response): Versioned {
	const stamp = response.headers.get('x-astering-settings-version')
	return stamp ? { ...data, settingsVersion: stamp } : data
}

export type Revisions = [string, string][]

// A checkbox remembers the revision visible when this server was selected.
// Selecting a different server must not silently renew older selections.
export function chooseRemotes(previous: Revisions, selected: string[], source: McpConnection[]): Revisions {
	const stamps = new Map(previous)
	return selected.map((id) => [
		id,
		stamps.get(id) ?? source.find((server) => server.id === id)?.revision ?? '',
	])
}

export function precondition(current: Versioned | undefined, remotes: Revisions): Record<string, string> {
	const headers: Record<string, string> = {}
	if (current?.settingsVersion) headers['x-astering-settings-version'] = current.settingsVersion
	const prefs = current?.preferences?.revision
	if (prefs !== undefined) headers['x-astering-profile-version'] = String(prefs)
	if (remotes.length) headers['x-astering-mcp-revisions'] = JSON.stringify(remotes)
	return headers
}
