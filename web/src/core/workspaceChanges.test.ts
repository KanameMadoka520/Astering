import { afterEach, describe, expect, it, vi } from 'vitest'
import { QueryClient, QueryObserver } from '@tanstack/svelte-query'
import {
	affected,
	mutation,
	projectAccessAffected,
	shareWorkspace,
	workspaceChannel,
} from './workspaceChanges'
afterEach(() => {
	vi.useRealTimers()
	vi.unstubAllGlobals()
})
describe('same-login changes', () => {
	it('recognizes task, project and attachment mutations by path without forwarding identifiers', () => {
		for (const path of [
			'/tasks/14/comments',
			'/tasks/44/attachments',
			'/projects/2/views/4/buckets/8/tasks',
			'/projects/5/tasks',
		]) {
			const action = mutation('/api/v2' + path)
			expect(affected(action, 'task')).toBe(true)
			expect(affected(action, 'board')).toBe(true)
			expect(affected(action, 'projects')).toBe(false)
		}
		for (const path of [
			'/projects',
			'/projects/7/versions/9/restore',
			'/projects/8/users',
			'/teams/3',
			'/labels/3',
			'/filters/22',
		]) {
			const action = mutation('/api/v2' + path)
			expect(affected(action, 'projects')).toBe(true)
			expect(affected(action, 'views')).toBe(true)
			expect(affected(action, 'settings')).toBe(false)
		}
		expect(affected(mutation('/api/v2/drive/files/3/cover'), 'backdrop')).toBe(true)
		for (const path of ['notes', 'tasks-extra', 'user/settings', 'user/token/refresh', 'drive/files'])
			expect(mutation('/api/v2/' + path)).toBe(0)
	})
	it('separates other identities and logins without exposing a session id in the channel', async () => {
		const key = await workspaceChannel('1/synthetic')
		expect(key).toMatch(/^astering\.workspace\.[0-9a-f]{64}$/)
		expect(key).toBe(await workspaceChannel('1/synthetic'))
		expect(key).not.toBe(await workspaceChannel('2/synthetic'))
		expect(key).not.toBe(await workspaceChannel('1/other'))
	})
	it('rechecks notification visibility for access changes without reacting to ordinary workspace updates', () => {
		expect(projectAccessAffected('notifications')).toBe(true)
		expect(affected(mutation('/api/v2/tasks/14/comments'), 'notifications')).toBe(false)
		expect(affected(mutation('/api/v2/projects/8/users'), 'notifications')).toBe(false)
		expect(projectAccessAffected('settings')).toBe(false)
	})
	it('falls back to focus revalidation without a secure channel', () => {
		vi.stubGlobal('crypto', undefined)
		expect(shareWorkspace('1/synthetic', new AbortController().signal, new QueryClient())).toBeUndefined()
	})
	it('coalesces peer edits, honors visibility and never refreshes after logout', async () => {
		const pages = new Map<string, BroadcastChannel[]>()
		const sent: unknown[] = []
		class Port {
			onmessage?: ({ data }: { data: unknown }) => void
			constructor(readonly name: string) {
				const ports = pages.get(name) ?? []
				ports.push(this as unknown as BroadcastChannel)
				pages.set(name, ports)
			}
			postMessage(data: unknown) {
				sent.push(data)
				for (const port of pages.get(this.name) ?? [])
					if (port !== (this as unknown as BroadcastChannel))
						port.onmessage?.(new MessageEvent('message', { data }))
			}
			close() {
				pages.set(
					this.name,
					pages.get(this.name)!.filter((port) => port !== (this as unknown as BroadcastChannel)),
				)
			}
		}
		const doc = Object.assign(new EventTarget(), { hidden: false })
		vi.stubGlobal('document', doc)
		vi.stubGlobal('navigator', { onLine: true })
		vi.stubGlobal('window', Object.assign(new EventTarget(), { setTimeout }))
		vi.stubGlobal('BroadcastChannel', Port)
		const cache = new QueryClient()
		const first = new AbortController(),
			second = new AbortController(),
			unrelated = new AbortController()
		const emit = shareWorkspace('1/synthetic', first.signal, new QueryClient())!
		const other = shareWorkspace('1/unrelated', unrelated.signal, new QueryClient())!
		shareWorkspace('1/synthetic', second.signal, cache)
		const active = ['board', 3],
			hidden = ['views', 12],
			untouched = ['settings'],
			wellness = ['wellness', 'feed'],
			drive = ['drive', 'list', { origin: 'wellness' }],
			storage = ['storage', 'files']
		for (const key of [active, hidden, untouched, wellness, drive, storage]) cache.setQueryData(key, 1)
		const reload = vi.fn(async () => 2)
		const release = new QueryObserver(cache, {
			queryKey: active,
			staleTime: Infinity,
			queryFn: reload,
		}).subscribe(() => {})
		try {
			await vi.waitFor(() => expect([...pages.values()].map((q) => q.length).sort()).toEqual([1, 2]))
			vi.useFakeTimers()
			window.setTimeout = setTimeout as unknown as typeof window.setTimeout
			other()
			await vi.advanceTimersByTimeAsync(1300)
			expect(reload).not.toHaveBeenCalled()
			doc.hidden = true
			for (let i = 0; i < 12; i++) emit(new Request('https://local.example.test/api/v2/tasks/4'))
			await vi.advanceTimersByTimeAsync(3000)
			expect(reload).not.toHaveBeenCalled()
			doc.hidden = false
			doc.dispatchEvent(new Event('visibilitychange'))
			await vi.advanceTimersByTimeAsync(120)
			expect(reload).toHaveBeenCalledTimes(1)
			expect(cache.getQueryData(active)).toBe(2)
			expect(cache.getQueryState(hidden)?.isInvalidated).toBe(true)
			expect(cache.getQueryState(untouched)?.isInvalidated).toBe(false)
			expect(new Set(sent)).toEqual(new Set([1, 3]))
			for (const key of [wellness, drive, storage]) cache.setQueryData(key, 1)
			other('wellness')
			await vi.advanceTimersByTimeAsync(1300)
			expect(cache.getQueryState(wellness)?.isInvalidated).toBe(false)
			expect(cache.getQueryState(drive)?.isInvalidated).toBe(false)
			expect(cache.getQueryState(storage)?.isInvalidated).toBe(false)
			emit('wellness')
			await vi.advanceTimersByTimeAsync(1300)
			expect(cache.getQueryState(wellness)?.isInvalidated).toBe(true)
			expect(cache.getQueryState(drive)?.isInvalidated).toBe(true)
			expect(cache.getQueryState(storage)?.isInvalidated).toBe(true)
			expect(sent.at(-1)).toBe(4)
			expect(reload).toHaveBeenCalledTimes(1)
			emit()
			second.abort()
			await vi.advanceTimersByTimeAsync(2000)
			expect(reload).toHaveBeenCalledTimes(1)
		} finally {
			first.abort()
			second.abort()
			unrelated.abort()
			release()
			cache.clear()
		}
	})
})
