import { test, expect } from 'vitest'
import { activities, chatOptions, models, profiles, selectedProfile, unsupported } from './live'

async function collect(raw: string) {
	const input = new ReadableStream<Uint8Array>({
		start(c) {
			for (const b of new TextEncoder().encode(raw)) c.enqueue(Uint8Array.of(b))
			c.close()
		},
	})
	const rows = []
	for await (const event of activities(input, new AbortController().signal)) rows.push(event.turn)
	return rows
}
test('multibyte UTF-8 SSE, comments, multiple lines and a truncated tail', async () => {
	const msg = { id: 'x', status: 'running', result: { reply: '对话 · ᚠ' } }
	const stream =
		': keepalive\r\n\r\nevent: activity\r\ndata: {\r\ndata: "turn":' +
		JSON.stringify(msg) +
		'}\r\n\r\nevent: activity\ndata: {"turn":{"id":"x","status":"completed"}}\n\nevent: activity\ndata: {"turn":'
	await expect(collect(stream)).resolves.toEqual([msg, { id: 'x', status: 'completed' }])
	await expect(collect('event: activity\ndata: {"turn":{}}\n\n')).rejects.toThrow('incomplete_activity')
})
test('full and chat-only complement existing profiles without changing required search', () => {
	const custom = { id: 'custom-1', options: { enable_subagents: true } }
	const p = profiles({ preferences: { profiles: [custom] } }, false)
	expect(p.map((x) => [x.options?.approval, x.options?.max_operations])).toEqual([
		['unattended', 100],
		['review', undefined],
		['smart', 20],
		['review', 30],
		['smart', 40],
		['review', 80],
		[undefined, undefined],
	])
	expect(p.map((entry) => entry.id)).toEqual(['full', 'chat', 'ask', 'plan', 'assist', 'batch', 'custom-1'])
	expect(chatOptions(p[0].options, [])).toMatchObject({
		approval: 'unattended',
		allow_delete: true,
		mode: 'write',
		mcp_server_ids: [],
		tool_modules: { project_tasks: 'write', compass: 'write', notes: 'write', wellness: 'write' },
	})
	expect(p[1].options).toMatchObject({
		search_mode: 'off',
		enable_subagents: false,
		allow_delete: false,
		tool_modules: { project_tasks: 'off', compass: 'off', notes: 'off', wellness: 'off' },
	})
	expect(unsupported(custom.options)).toBe(false)
	expect(unsupported({ search_mode: 'required' })).toBe(true)
	expect(unsupported({ search_mode: 'required' }, true)).toBe(false)
	expect(unsupported({ mcp_server_ids: ['one'] })).toBe(false)
	expect(unsupported({ mode: 'read' })).toBe(false)
})
test('voice-only and invalid connections are excluded', () => {
	expect(
		models({
			connections: [
				{ id: 'a', kind: 'transcription' },
				{ kind: 'chat' },
				{ id: 'b', kind: 'chat', resolved: { input_types: ['text', 'image'] } },
			],
		}),
	).toEqual([{ id: 'b', name: 'b', model: undefined, shared: undefined, images: true }])
})
test('delta-v1 frames apply without mutating earlier snapshots, with revision and property guards', async () => {
	const start =
		'event: snapshot\ndata: {"revision":1,"snapshot":{"turn":{"id":"a","status":"running","result":{"reply":"甲"}}}}\n\n'
	const patch = (base: number, key: string) =>
		'event: delta\ndata: ' +
		JSON.stringify({
			base,
			revision: base + 1,
			patch: [{ op: 'append', path: ['turn', 'result', key], value: '乙' }],
		}) +
		'\n\n'
	const frames = await collect(start + patch(1, 'reply'))
	expect(frames.map((f) => f.result?.reply)).toEqual(['甲', '甲乙'])
	await expect(collect(start + patch(9, 'reply'))).rejects.toThrow('stale_delta')
	await expect(collect(patch(1, 'reply'))).rejects.toThrow('stale_delta')
	await expect(collect(start + patch(1, '__proto__'))).rejects.toThrow('Invalid conversation event operation')
})

test('deleted explicit profiles cannot switch to a different provider, untouched drafts follow the default', () => {
	const old = { id: 'custom-a', options: { connection_id: 'prior-model' } }
	const selected = { id: 'custom-b', options: { connection_id: 'new-model' } }
	const choices = profiles({ preferences: { profiles: [selected] } }, false)
	expect(selectedProfile(choices, '', undefined)?.id).toBe('full')
	expect(selectedProfile(choices, '', selected.id)).toBe(selected)
	expect(selectedProfile(choices, 'assist', selected.id)?.id).toBe('assist')
	expect(selectedProfile(choices, old.id, selected.id)).toBeUndefined()
	expect(selectedProfile(choices, old.id, selected.id, old)).toBeUndefined()
	expect(selectedProfile(choices, '', old.id)).toBeUndefined()
	const custom = { ...selected, name: 'Temporary' }
	expect(selectedProfile(choices, selected.id, 'ask', custom)).toBe(custom)
})
test('chat MCP comes only from the picker even for migrated templates', () => {
	const old = { connection_id: 'current-model', mcp_server_ids: ['old'] }
	expect(chatOptions(old, [])).toEqual({ connection_id: 'current-model', mcp_server_ids: [] })
	const picks = ['explicit']
	const call = chatOptions(old, picks)
	picks.push('late')
	expect(call.mcp_server_ids).toEqual(['explicit'])
	expect(old.mcp_server_ids).toEqual(['old'])
})
