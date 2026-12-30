import { replaceEqualDeep } from '@tanstack/svelte-query'
import * as sdk from '@sdk/sdk.gen'
import type { NoteActivity, NoteActivityPage, NoteCollaboration } from '@sdk/types.gen'
import { Failure, type Session } from '../core/session'
import { target } from './link'

export type CollaborationTab = 'members' | 'activity'
export type MemberRole = 'viewer' | 'editor'
export type MemberChange =
	{ username: string; role: MemberRole } | { username: string; user_id: number; role: MemberRole | 'remove' }

export const collaborationKey = (id: number) => ['notes', 'collaboration', id] as const
export const activityKey = (id: number) => ['notes', 'activity', id] as const
const pageSize = 25
const defaults = { staleTime: 0, gcTime: 0, retry: false } as const
const unavailable = (error: unknown) => error instanceof Failure && [401, 403, 404].includes(error.status)
const httpStatus = (error: unknown) => (error instanceof Failure ? error.status : 0)

export function collaborationScope(session: Session, id: number) {
	const life = new AbortController()
	const signal = AbortSignal.any([session.signal, life.signal])
	let revoked = false
	return {
		session,
		id,
		signal,
		get revoked() {
			return revoked
		},
		close: () => life.abort(),
		revoke(origin?: 'members' | { before?: number }) {
			if (signal.aborted) return
			revoked = true
			life.abort()
			const members = { queryKey: collaborationKey(id), exact: true } as const
			const activity = { queryKey: activityKey(id) } as const
			// Cancel older reads before clearing their private snapshots.
			if (origin !== 'members') void session.cache.cancelQueries(members)
			void session.cache.cancelQueries({
				...activity,
				predicate: (query) => typeof origin !== 'object' || query.queryKey[3] !== origin.before,
			})
			session.cache.setQueriesData<NoteCollaboration | null>(members, () => null)
			session.cache.setQueriesData<NoteActivityPage | null>(activity, () => null)
		},
	}
}
type Scope = ReturnType<typeof collaborationScope>
type Request = { signal: AbortSignal }

function guard(scope: Scope, signal = scope.signal) {
	scope.session.check()
	signal.throwIfAborted()
}

function roster(data: NoteCollaboration) {
	if (!Number.isSafeInteger(data?.version) || data.version < 1 || !Array.isArray(data.members))
		throw new Error('Invalid collaboration response')
	return data
}

export function collaborationQuery(scope: Scope) {
	const { session, id } = scope
	return {
		...defaults,
		queryKey: collaborationKey(id),
		refetchOnWindowFocus: 'always' as const,
		refetchInterval: 30000,
		structuralSharing: (old: unknown, fresh: unknown) => {
			const previous = old as NoteCollaboration | null | undefined
			const next = fresh as NoteCollaboration | null
			if (scope.revoked) return null
			if (scope.signal.aborted) return previous ?? null
			// Compare at cache commit, including a member write between GET and its publication.
			if (previous && next && previous.version > next.version) return previous
			return replaceEqualDeep(previous, next)
		},
		queryFn: async ({ signal }: Request): Promise<NoteCollaboration | null> => {
			const request = AbortSignal.any([scope.signal, signal])
			guard(scope, request)
			try {
				const { data } = await sdk.noteCollaboration({
					client: session.client,
					path: { id },
					signal: request,
				})
				guard(scope, request)
				return roster(data)
			} catch (error) {
				if (request.aborted || !unavailable(error)) throw error
				scope.revoke('members')
				return null
			}
		},
	}
}

export function activityQuery(scope: Scope, before?: number) {
	const { session, id } = scope
	return {
		...defaults,
		queryKey: [...activityKey(id), before] as const,
		refetchOnWindowFocus: false,
		structuralSharing: (previous: unknown, next: unknown) =>
			scope.revoked ? null : scope.signal.aborted ? (previous ?? null) : replaceEqualDeep(previous, next),
		queryFn: async ({ signal }: Request): Promise<NoteActivityPage | null> => {
			const request = AbortSignal.any([scope.signal, signal])
			guard(scope, request)
			try {
				const { data } = await sdk.noteActivity({
					client: session.client,
					path: { id },
					query: { before, per_page: pageSize },
					signal: request,
				})
				guard(scope, request)
				const { items, next_cursor: cursor } = data
				if (
					items.length > pageSize ||
					items.some(
						(item, index) =>
							!Number.isSafeInteger(item.id) ||
							item.id < 1 ||
							item.id >= (items[index - 1]?.id ?? before ?? Infinity),
					) ||
					(data.has_more && (!items.length || cursor !== items.at(-1)?.id))
				)
					throw new Error('Invalid activity cursor')
				return data
			} catch (error) {
				if (request.aborted || !unavailable(error)) throw error
				scope.revoke({ before })
				return null
			}
		},
	}
}

async function checkWriteFailure(scope: Scope, error: unknown) {
	if (scope.signal.aborted) return
	const status = httpStatus(error)
	if (status === 401 || status === 404) scope.revoke()
	else if (status === 403 || status === 408 || status === 409 || !status || status >= 500)
		await refreshCollaboration(scope)
}

export function refreshCollaboration({ session, id }: Scope) {
	return session.cache.invalidateQueries({ queryKey: collaborationKey(id), exact: true })
}

export async function updateMember(scope: Scope, change: MemberChange, expected_version: number) {
	const { session, id, signal } = scope
	guard(scope)
	try {
		const { data } = await sdk.noteMemberUpdate({
			client: session.client,
			path: { id },
			body: { ...change, expected_version },
			signal,
		})
		guard(scope)
		const saved = roster(data)
		session.cache.setQueryData<NoteCollaboration | null>(collaborationKey(id), (current) =>
			current && current.version <= saved.version ? saved : current,
		)
		void refreshCollaboration(scope)
		void session.cache.invalidateQueries({ queryKey: activityKey(id) })
	} catch (error) {
		await checkWriteFailure(scope, error)
		throw error
	}
}

export async function leaveCollaboration(scope: Scope, expected_version: number) {
	const { session, id, signal } = scope
	guard(scope)
	try {
		await sdk.noteCollaborationLeave({
			client: session.client,
			path: { id },
			body: { expected_version },
			signal,
		})
		guard(scope)
		scope.revoke()
	} catch (error) {
		await checkWriteFailure(scope, error)
		throw error
	}
}

export function memberProblem(error: unknown) {
	if (!(error instanceof Failure)) return 'uncertain'
	if (error.status === 409) return 'conflict'
	if (error.status === 403) return 'role'
	if (error.status === 422) {
		switch (error.detail) {
			case 'note_member_unavailable':
				return 'account'
			case 'note_member_limit':
				return 'limit'
			default:
				return 'invalid'
		}
	}
	return error.status >= 500 || error.status === 408 || error.status === 429 ? 'uncertain' : 'failed'
}

export function noteAddress(id: number, origin: string) {
	return new URL(target(id), origin).href
}

const repeatable = new Set<NoteActivity['kind']>(['edit', 'voice', 'import', 'assistant'])
const burst = 5 * 60 * 1000

export function groupActivity(items: NoteActivity[]) {
	const groups: NoteActivity[][] = []
	for (const item of items) {
		const last = groups.at(-1)
		const newest = last?.[0]
		const age = newest ? Date.parse(newest.created) - Date.parse(item.created) : NaN
		if (
			last &&
			newest?.author.id === item.author.id &&
			newest.kind === item.kind &&
			repeatable.has(item.kind) &&
			age >= 0 &&
			age <= burst
		) {
			last.push(item)
		} else groups.push([item])
	}
	return groups
}
