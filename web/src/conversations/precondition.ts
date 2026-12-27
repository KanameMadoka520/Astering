import type { McpConnection, Settings } from '@sdk/types.gen'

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
