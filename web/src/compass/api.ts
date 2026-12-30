import { discardPositions } from './positions'
import { receiptRoute } from '../core/creation'
import * as sdk from '@sdk/sdk.gen'
import type { CompassEntryBodyWritable, CompassSpaceBodyWritable } from '@sdk/types.gen'
import type { Session } from '../core/session'
import { guard, invalidateDrive } from '../drive/service'
import type { AudienceKind, AudienceOption } from './audience'
import {
	normalizeEntry,
	normalizeSpace,
	filters,
	id,
	empty,
	type Book,
	type Entry,
	type Space,
} from './model'

const index = ['compass', 'index'] as const
const shelf = (n: number) => ['compass', 'space', n] as const
const story = (n: number) => ['compass', 'entry', n] as const
const short = { gcTime: 90000, staleTime: 15000 }
const accessRefresh = 30000
type Signal = { signal: AbortSignal }
export function spaces(session: Session) {
	return {
		...short,
		queryKey: index,
		refetchOnWindowFocus: 'always' as const,
		queryFn: async ({ signal }: Signal) => {
			const all: Space[] = []
			for (let page = 1; ; page++) {
				const { data } = await sdk.compassSpacesList({
					client: session.client,
					query: { page, per_page: 50 },
					signal,
				})
				guard(session, signal)
				all.push(...(data.items ?? []).map((row) => normalizeSpace(row)))
				if (page >= (data.total_pages ?? 1) || !data.items?.length) break
			}
			return Array.from(new Map(all.map((item) => [item.id, item])).values())
		},
	}
}
export function teams(session: Session) {
	return {
		...short,
		queryKey: ['compass', 'teams'],
		queryFn: async ({ signal }: Signal) => {
			const choices = new Map<number, { id: number; name: string; admin: boolean; memberCount: number }>()
			for (let page = 1; ; page++) {
				const { data } = await sdk.teamsList({
					client: session.client,
					query: { page, per_page: 50 },
					signal,
				})
				guard(session, signal)
				for (const team of data.items ?? []) {
					const membership = team.members?.find((member) => member.id === session.user.id)
					if (id(team.id) && membership)
						choices.set(team.id, {
							id: team.id,
							name: team.name || '#' + team.id,
							admin: !!membership.admin,
							memberCount: team.members?.length ?? 0,
						})
				}
				if (page >= (data.total_pages ?? 1) || !data.items?.length) break
			}
			return [...choices.values()].sort(
				(a, b) => Number(b.admin) - Number(a.admin) || a.name.localeCompare(b.name),
			)
		},
	}
}

export function teamName(session: Session, team: number) {
	return {
		queryKey: ['compass', 'teams', team],
		enabled: id(team),
		gcTime: 0,
		queryFn: async ({ signal }: Signal) => {
			const { data } = await sdk.teamsRead({ client: session.client, path: { id: team }, signal })
			guard(session, signal)
			return data.id === team ? (data.name ?? '') : ''
		},
	}
}
export function teamAuthor(session: Session, team: number, person: number) {
	return {
		queryKey: ['compass', 'team-author', team, person],
		enabled: id(team) && id(person),
		gcTime: 0,
		queryFn: async ({ signal }: Signal) => {
			const { data } = await sdk.teamsRead({ client: session.client, path: { id: team }, signal })
			guard(session, signal)
			if (data.id !== team || !data.members?.some((member) => member.id === session.user.id)) return ''
			const author = data.members.find((member) => member.id === person)
			return author?.name?.trim() || author?.username || ''
		},
	}
}
export function spaceQuery(session: Session, space: number) {
	return {
		queryKey: [...shelf(space), 'header'],
		enabled: id(space),
		gcTime: 0,
		refetchOnWindowFocus: 'always' as const,
		refetchInterval: ({ state }: { state: { data?: Space } }) =>
			state.data?.team_id ? accessRefresh : (false as const),
		queryFn: async ({ signal }: Signal) => {
			const { data } = await sdk.compassSpacesRead({ client: session.client, path: { space }, signal })
			guard(session, signal)
			return normalizeSpace(data, space)
		},
	}
}
export function entryQuery(session: Session, entry: number) {
	return {
		queryKey: [...story(entry), 'article'],
		enabled: id(entry),
		gcTime: 0,
		refetchOnWindowFocus: 'always' as const,
		refetchInterval: ({ state }: { state: { data?: Entry } }) => {
			if (!state.data) return false as const
			const header = session.cache.getQueryData<Space>([...shelf(state.data.space_id), 'header'])
			return header?.team_id === 0 ? (false as const) : accessRefresh
		},
		queryFn: async ({ signal }: Signal) => {
			const { data } = await sdk.compassEntriesRead({ client: session.client, path: { entry }, signal })
			guard(session, signal)
			return normalizeEntry(data, entry)
		},
	}
}
export async function recheckAccess(session: Session, space: number, entry?: number) {
	const keys = [spaceQuery(session, space).queryKey, ...(entry ? [entryQuery(session, entry).queryKey] : [])]
	await Promise.all(keys.map((queryKey) => session.cache.invalidateQueries({ queryKey, exact: true })))
	return keys.every((queryKey) => session.cache.getQueryState(queryKey)?.status === 'success')
}
export function entries(session: Session, space: number, book: Book = empty, team = false) {
	const query = filters(book)
	return {
		...short,
		networkMode: 'online' as const,
		refetchOnWindowFocus: team ? ('always' as const) : true,
		refetchInterval: team ? accessRefresh : (false as const),
		queryKey: [...shelf(space), 'entries', query],
		queryFn: async ({ signal }: Signal) => {
			const { data } = await sdk.compassEntriesList({
				client: session.client,
				path: { space },
				query,
				signal,
			})
			guard(session, signal)
			const rows = (data.items ?? []).map((item) => normalizeEntry(item, undefined, space))
			return { rows, total: data.total ?? rows.length, pages: Math.max(data.total_pages ?? 1, 1) }
		},
	}
}
export function catalog(session: Session, space: number, team = false) {
	return {
		...short,
		queryKey: [...shelf(space), 'topics'],
		refetchOnWindowFocus: team ? ('always' as const) : true,
		refetchInterval: team ? accessRefresh : (false as const),
		queryFn: async ({ signal }: Signal) => {
			const { data } = await sdk.compassTopicsList({ client: session.client, path: { space }, signal })
			guard(session, signal)
			return data
		},
	}
}
export type EntryWrite = CompassEntryBodyWritable
export function audienceOptions(
	session: Session,
	space: number,
	kind: AudienceKind,
	query: { q?: string; ids?: string; page: number; per_page: number },
	enabled: boolean,
) {
	return {
		queryKey: [...shelf(space), 'audience-options', kind, query],
		enabled,
		gcTime: 0,
		retry: false,
		queryFn: async ({ signal }: Signal) => {
			const rows: AudienceOption[] = []
			let page = query.page
			let pages = 1
			do {
				const { data } = await sdk.compassSpacesAudienceOptions({
					client: session.client,
					path: { space },
					query: { ...query, page, kind },
					cache: 'no-store',
					signal,
				})
				guard(session, signal)
				rows.push(...(data.items ?? []).filter((item) => id(item.id) && typeof item.name === 'string'))
				pages = data.total_pages ?? 1
				page++
			} while (query.ids && page <= pages)
			return { rows, pages }
		},
	}
}
export function revisions(session: Session, entry: number, page: number) {
	return {
		queryKey: [...story(entry), 'history', page],
		gcTime: 0,
		queryFn: async ({ signal }: Signal) => {
			const { data } = await sdk.compassRevisionsList({
				client: session.client,
				path: { entry },
				query: { page, per_page: 24 },
				signal,
			})
			guard(session, signal)
			const rows = (data.items ?? []).filter((row) => id(row.revision) && row.entry_id === entry)
			return { rows, total: data.total ?? rows.length, pages: Math.max(1, data.total_pages ?? 1) }
		},
	}
}
export function snapshot(session: Session, item: Entry, revision: number) {
	return {
		queryKey: [...story(item.id), 'version', revision],
		enabled: id(revision),
		gcTime: 0,
		queryFn: async ({ signal }: Signal) => {
			const { data } = await sdk.compassRevisionsRead({
				client: session.client,
				path: { entry: item.id, revision },
				signal,
			})
			guard(session, signal)
			if (data.revision !== revision) throw new Error('Invalid snapshot')
			return normalizeEntry(data, item.id, item.space_id)
		},
	}
}
function refresh(session: Session, space: number, entry?: number) {
	session.check()
	for (const queryKey of [index, shelf(space), ...(entry ? [story(entry)] : [])])
		void session.cache.invalidateQueries({ queryKey })
	void invalidateDrive(session)
}
export async function saveBook(
	session: Session,
	body: CompassSpaceBodyWritable,
	signal: AbortSignal,
	space?: number,
) {
	guard(session, signal)
	const request = { client: session.client, signal, body }
	const { data } = space
		? await sdk.compassSpacesUpdate({ ...request, path: { space } })
		: await sdk.compassSpacesCreate(request)
	guard(session, signal)
	const next = normalizeSpace(data, space)
	refresh(session, next.id)
	return next
}
export async function saveEntry(
	session: Session,
	space: number,
	body: EntryWrite,
	signal: AbortSignal,
	entry?: number,
	creationKey?: string,
) {
	guard(session, signal)
	const request = { client: session.client, body, signal }
	const { data } = entry
		? await sdk.compassEntriesUpdate({ ...request, path: { entry } })
		: await sdk.compassEntriesCreate({
				...request,
				path: { space },
				...(creationKey ? receiptRoute('/compass/spaces/{space}/entries', creationKey) : {}),
			})
	guard(session, signal)
	return publishEntry(session, normalizeEntry(data, entry, space), signal)
}
export async function restore(session: Session, item: Entry, revision: number, signal: AbortSignal) {
	guard(session, signal)
	const { data } = await sdk.compassRevisionsRestore({
		client: session.client,
		path: { entry: item.id, revision },
		body: { expected_revision: item.revision },
		signal,
	})
	guard(session, signal)
	return publishEntry(session, normalizeEntry(data, item.id, item.space_id), signal)
}
export async function restoreToLibrary(session: Session, item: Entry, signal: AbortSignal) {
	guard(session, signal)
	const { data } = await sdk.patchCompassEntriesRead({
		client: session.client,
		path: { entry: item.id },
		body: [
			{ op: 'replace', path: '/revision', value: item.revision },
			{ op: 'replace', path: '/state', value: 'active' },
		],
		signal,
	})
	guard(session, signal)
	return publishEntry(session, normalizeEntry(data, item.id, item.space_id), signal)
}
export async function publishEntry(session: Session, next: Entry, signal: AbortSignal, readBack = false) {
	const queryKey = entryQuery(session, next.id).queryKey
	await session.cache.cancelQueries({ queryKey })
	guard(session, signal)
	session.cache.setQueryData<Entry>(queryKey, (previous) =>
		previous && previous.revision > next.revision ? previous : next,
	)
	refresh(session, next.space_id, readBack ? undefined : next.id)
	return next
}
export async function purge(session: Session, item: Entry, signal: AbortSignal) {
	guard(session, signal)
	if (item.state !== 'trashed' || item.max_permission !== 2) throw new Error('Not allowed')
	await sdk.compassEntriesDelete({
		client: session.client,
		path: { entry: item.id },
		query: { revision: item.revision },
		signal,
	})
	guard(session, signal)
	session.cache.removeQueries({ queryKey: story(item.id) })
	refresh(session, item.space_id)
}
export function revoke(session: Session, space?: number, entry?: number) {
	discardPositions(session, space)
	// Removed users must not retain old summaries in inactive filters or search results.
	if (session.signal.aborted) return
	for (const queryKey of [
		space ? shelf(space) : ['compass', 'space'],
		entry ? story(entry) : ['compass', 'entry'],
	]) {
		session.cache.removeQueries({ queryKey, type: 'inactive' })
	}
	session.cache.removeQueries({ queryKey: index, type: 'inactive' })
	void session.cache.invalidateQueries({ queryKey: index })
}
export function revokeEntry(session: Session, entry: number, space: number) {
	if (session.signal.aborted) return
	const queryKey = story(entry)
	void session.cache.cancelQueries({ queryKey }, { revert: false })
	session.cache.removeQueries({ queryKey, type: 'inactive' })
	for (const query of session.cache.getQueryCache().findAll({ queryKey, type: 'active' })) {
		// An observed query keeps its last successful data on refetch errors.
		query.setState({ data: undefined })
	}
	if (space) {
		session.cache.removeQueries({ queryKey: shelf(space), type: 'inactive' })
		void session.cache.invalidateQueries({ queryKey: shelf(space), type: 'active' })
	}
}
