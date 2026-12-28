import { beforeEach, expect, it, vi } from 'vitest'
import { QueryClient } from '@tanstack/svelte-query'
import type { Session } from './session'
import { boardSource } from './projects'

const handlers = vi.hoisted(() => ({ bucketsUpdate: vi.fn(), taskRoutineCheckIn: vi.fn() }))
vi.mock('@sdk/sdk.gen', () => handlers)
vi.mock('./session', () => ({ Failure: class Failure extends Error {} }))

beforeEach(() => {
	vi.resetAllMocks()
	handlers.bucketsUpdate.mockResolvedValue({ data: { id: 8 } })
	handlers.taskRoutineCheckIn.mockResolvedValue({ data: { id: 14, project_id: 7 } })
})

function actions(guest?: number, permission = 1, archived = false) {
	const session = {
		cache: new QueryClient(),
		client: {},
		signal: new AbortController().signal,
		check: vi.fn(),
		guest,
	} as unknown as Session
	return boardSource(session, { id: 7, max_permission: permission, is_archived: archived }, { id: 17 })
		.actions
}

it('keeps the existing lane position on rename even when the server replaces the row', async () => {
	const original = { id: 8, position: 13.25, limit: 50, title: '旧标题', tasks: [{ id: 14 }] }
	await actions().onupdatebucket(original, { title: '修订', limit: 0 })
	expect(handlers.bucketsUpdate.mock.calls[0][0]).toEqual({
		client: {},
		path: { project: 7, view: 17, bucket: 8 },
		body: { title: '修订', position: 13.25, limit: 0 },
	})
	await actions().onupdatebucket(original, { position: 0, tasks: [] })
	expect(handlers.bucketsUpdate.mock.calls[1][0].body).toEqual({ title: '旧标题', limit: 50, position: 0 })
})

it('allows check-ins on writable shared boards only and never grants account actions', async () => {
	expect(actions(12, 0).oncheckin).toBeUndefined()
	expect(actions(12, 2, true).oncheckin).toBeUndefined()
	const write = actions(12)
	expect(write.onfavorite).toBeUndefined()
	expect(write.relate).toBeUndefined()
	await write.oncheckin!({
		id: 14,
		project_id: 7,
		routine: { enabled: true, date: '2026-12-28', revision: 3 },
	})
	expect(handlers.taskRoutineCheckIn.mock.calls[0][0]).toEqual({
		client: {},
		path: { task: 14 },
		body: { date: '2026-12-28', completed: true, revision: 3 },
	})
})
