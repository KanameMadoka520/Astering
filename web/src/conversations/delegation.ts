import type { ChatAttachment, Conversation, RunResult, McpConnection } from '@sdk/types.gen'
import { isImage } from './format'
import { wallos } from './mcp'
import type { Revisions } from './precondition'

// This extension is intentionally separate from persisted profile options.
// Only the chat composer may opt in, once, for the current model and turn.
export type ChildAccess = { mcp_server_ids: string[]; image_ids: string[] }
export type ChildGrant = { stamp: string; scope: ChildAccess }
export const noChildren = (): ChildAccess => ({ mcp_server_ids: [], image_ids: [] })
export type SourceImage = { file: ChatAttachment; turn: number }

export function sourceImages(chat: Conversation, start = 0) {
	const entries = new Map<string, SourceImage>()
	const add = (file: ChatAttachment, turn: number) => {
		if (!file.id || file.missing || !isImage(file) || entries.has(file.id)) return
		entries.set(file.id, { file, turn })
	}
	for (const file of chat.draft_attachments ?? []) add(file, 0)
	const turns = chat.turns ?? []
	for (let i = turns.length - 1; i >= 0; i--)
		for (const file of turns[i].attachments ?? []) add(file, start + i + 1)
	return entries
}

export function canRead(connection: McpConnection, stamps: Revisions) {
	if (!connection.enabled || !connection.has_key || !connection.id || !connection.revision) return false
	if (!stamps.some(([id, rev]) => connection.id === id && connection.revision === rev)) return false
	if (connection.preset === 'wallos' && connection.url === wallos) return true
	return !!connection.read_tools?.length
}

export function sentIds(chat: Conversation, scope?: ChildAccess) {
	const ids = new Set((chat.draft_attachments ?? []).map((file) => file.id!))
	for (const id of scope?.image_ids ?? []) ids.add(id)
	return [...ids]
}

// A stale choice blocks sending. Preserve the selection until the user
// explicitly confirms changes. It may belong to a timed-out request.
export function conflict(
	grant: ChildGrant | undefined,
	stamp: string,
	images: Map<string, SourceImage>,
	stamps: Revisions,
	vision: boolean,
	selected: readonly string[],
) {
	if (!grant) return false
	const { image_ids, mcp_server_ids } = grant.scope
	return (
		stamp !== grant.stamp ||
		image_ids.some((id) => !vision || !images.has(id)) ||
		mcp_server_ids.some((id) => !selected.includes(id) || !stamps.some(([key, rev]) => key === id && rev))
	)
}

export function grantRecord(run: RunResult) {
	const { subagent_access: value, subagent_servers: names } = run as RunResult & {
		subagent_access?: ChildAccess
		subagent_servers?: Record<string, string>
	}
	const list = (items: unknown) => Array.isArray(items) && items.every((id) => typeof id === 'string')
	if (!value || !list(value.image_ids) || !list(value.mcp_server_ids)) return
	return {
		...value,
		labels: value.mcp_server_ids.map((id) => {
			const name = names?.[id]
			return typeof name === 'string' && name.trim() ? name + ' · ' + id.slice(0, 8) : id
		}),
	}
}
