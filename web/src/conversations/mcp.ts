import type { McpConnection, McpConnectionWritable, McpSettings } from '@sdk/types.gen'
import * as sdk from '@sdk/sdk.gen'
import type { Session } from '../core/session'
export const wallos = 'https://wallos.tcymc.space/api/agent/mcp.php'
const key = ['arona', 'mcp'] as const
export function mcpQuery(session: Session, enabled = true) {
	return {
		queryKey: key,
		enabled,
		queryFn: async ({ signal }: { signal: AbortSignal }) => {
			const { data } = await sdk.tcyAiMcpSettings({ client: session.client, signal })
			session.check()
			return data
		},
		staleTime: 15000,
		gcTime: 30000,
	}
}
export function writableMcp(c: McpConnection): McpConnectionWritable {
	const { id, name, url, enabled, preset, transport, allow_write, allow_delete, read_tools } = c
	return {
		id,
		name,
		url,
		enabled,
		preset,
		transport,
		allow_write,
		allow_delete,
		read_tools: read_tools?.slice() ?? [],
	}
}
export function changedMcp(snapshot: McpSettings, id: string, change?: McpConnectionWritable) {
	const connections = (snapshot.connections ?? []).map(writableMcp)
	const index = connections.findIndex((c) => c.id === id)
	if (index >= 0) {
		if (change) connections[index] = change
		else connections.splice(index, 1)
	} else if (change) connections.push(change)
	return { revision: snapshot.revision, connections }
}
export async function saveMcp(
	session: Session,
	snapshot: McpSettings,
	id: string,
	change?: McpConnectionWritable,
) {
	const body = changedMcp(snapshot, id, change)
	await session.cache.cancelQueries({ queryKey: key })
	session.check()
	const { data } = await sdk.tcyAiMcpSaveSettings({ client: session.client, signal: session.signal, body })
	session.check()
	session.cache.setQueryData(key, data)
}
export async function testMcp(session: Session, body: McpConnectionWritable) {
	const { data } = await sdk.tcyAiMcpTest({ client: session.client, signal: session.signal, body })
	session.check()
	return data
}
