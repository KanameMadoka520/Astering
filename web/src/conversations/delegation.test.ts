import { describe, expect, it } from 'vitest'
import type { Conversation, McpConnection, RunResult } from '@sdk/types.gen'
import { canRead, conflict, grantRecord, sentIds, sourceImages, type ChildGrant } from './delegation'
import { wallos } from './mcp'
import type { Revisions } from './precondition'

const picture = (id: string) => ({ id, mime: 'image/png' })
const chat = {
	draft_attachments: [picture('today'), { id: 'plain', mime: 'text/plain' }],
	turns: [
		{ attachments: [picture('old'), picture('today')] },
		{ attachments: [picture('old'), { ...picture('gone'), missing: true }] },
	],
} as Conversation
const revisions: Revisions = [['approved', 'revision1']]
const grant: ChildGrant = { stamp: 'one', scope: { image_ids: ['old'], mcp_server_ids: ['approved'] } }

describe('Explicit delegation', () => {
	it('distinguishes draft and recent images, omits missing and sends only the selected reference', () => {
		const files = sourceImages(chat)
		expect([...files.keys()]).toEqual(['today', 'old'])
		expect(files.get('old')?.turn).toBe(2)
		expect(files.get('today')?.turn).toBe(0)
		expect(sentIds(chat)).toEqual(['today', 'plain'])
		expect(sentIds(chat, { image_ids: ['today', 'old'], mcp_server_ids: [] })).toEqual([
			'today',
			'plain',
			'old',
		])
	})
	it('requires the current selected connection and an independent read policy', () => {
		const server = {
			id: 'approved',
			revision: 'revision1',
			has_key: true,
			enabled: true,
			preset: 'custom',
			read_tools: ['one'],
		} as McpConnection
		expect(canRead(server, revisions)).toBe(true)
		expect(canRead({ ...server, allow_write: true, read_tools: [] }, revisions)).toBe(false)
		expect(canRead({ ...server, enabled: false }, revisions)).toBe(false)
		expect(canRead({ ...server, revision: 'changed' }, revisions)).toBe(false)
		expect(canRead({ ...server, read_tools: [], preset: 'wallos', url: wallos }, revisions)).toBe(true)
		expect(
			canRead({ ...server, read_tools: [], preset: 'wallos', url: wallos + '/unexpected' }, revisions),
		).toBe(false)
	})
	it('stops submission when granted scope changed or a file stopped being available', () => {
		const args = [sourceImages(chat), revisions, true, ['approved']] as const
		expect(conflict(grant, 'one', ...args)).toBe(false)
		expect(conflict(grant, 'other', ...args)).toBe(true)
		expect(conflict(grant, 'one', new Map(), revisions, true, ['approved'])).toBe(true)
		expect(conflict(grant, 'one', sourceImages(chat), [], true, ['approved'])).toBe(true)
		expect(conflict(grant, 'one', sourceImages(chat), revisions, false, ['approved'])).toBe(true)
		expect(conflict(grant, 'one', sourceImages(chat), revisions, true, [])).toBe(true)
	})
	it('labels grants using the immutable scoped receipt and tolerates old histories', () => {
		const row = {
			subagent_access: { image_ids: [], mcp_server_ids: ['1122334455'] },
			subagent_servers: { '1122334455': 'Research', unselected: 'Other' },
		}
		expect(grantRecord({} as RunResult)).toBeUndefined()
		expect(grantRecord({ subagent_access: {} } as RunResult)).toBeUndefined()
		expect(grantRecord(row as RunResult)?.labels).toEqual(['Research · 11223344'])
		expect(grantRecord({ subagent_access: row.subagent_access } as RunResult)?.labels).toEqual(['1122334455'])
	})
})
