import { test, expect } from 'vitest'
import { activities, models, profiles, unsupported } from './live'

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
test('profile defaults match .81 and required unsupported domains never silently fall back', () => {
	const custom = { id: 'custom-1', options: { enable_subagents: true } }
	const p = profiles({ preferences: { profiles: [custom] } }, false)
	expect(p.map((x) => [x.options?.approval, x.options?.max_operations])).toEqual([
		['smart', 20],
		['review', 30],
		['smart', 40],
		['review', 80],
		[undefined, undefined],
	])
	expect(unsupported(custom.options)).toBe(false)
	expect(unsupported({ search_mode: 'required' })).toBe(true)
	expect(unsupported({ search_mode: 'required' }, true)).toBe(false)
	expect(unsupported({ mcp_server_ids: ['one'] })).toBe(true)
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
