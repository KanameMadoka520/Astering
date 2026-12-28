import { filtersRead, filtersCreate, patchFiltersRead, filtersDelete } from '@sdk/sdk.gen'
import { createQuery } from '@tanstack/svelte-query'
import type { Project, SavedFilter } from '@sdk/types.gen'
import { changes, draft, fields, replacements, type Draft, filterID, projectID } from './model'
import { Failure, type Session } from '../core/session'
export function read(session: Session, p: () => number | null) {
	return createQuery(() => {
		const id = p()
		return {
			queryKey: ['saved-filter', id],
			enabled: !!id,
			staleTime: 0,
			queryFn: async ({ signal }) => {
				const { data } = await filtersRead({
					client: session.client,
					path: { filter: filterID(id!) },
					signal,
				})
				session.check()
				return data
			},
		}
	})
}

export async function setFavorite(session: Session, project: Project) {
	const id = project.id
	if (session.guest || !id || id >= -1 || !project.updated) throw new Failure(403)
	const filter = filterID(id)
	const { data } = await filtersRead({ client: session.client, path: { filter }, signal: session.signal })
	session.check()
	if (data.id !== filter || data.owner?.id !== session.user.id) throw new Failure(403)
	if (data.updated !== project.updated) throw new Failure(409)
	await save(session, { ...draft(data), favorite: !project.is_favorite }, data)
	if (session.cache.getQueryState(['projects'])?.status === 'error') throw new Failure(503)
}

export async function save(session: Session, d: Draft, old?: SavedFilter, remove = false) {
	const client = session.client
	const id = old?.id
	session.check()
	let next: number | null
	let snapshot: SavedFilter | undefined
	if (remove) {
		if (!id || !old?.updated) throw Error()
		await filtersDelete({
			client,
			path: { filter: id },
			headers: { 'X-Astering-Filter-Updated': old.updated },
		})
		next = null
	} else if (id) {
		if (!old.updated) throw Error()
		const body = changes(d, draft(old), old.updated)
		if (!body.length) return '/projects/' + projectID(id)
		const path = { filter: id }
		const { response, data, error } = await patchFiltersRead({ client, path, body, throwOnError: false })
		session.check()
		if (response?.status === 304) {
			// A bodyless no-op can also follow another tab's equivalent write.
			// Only leave the form once an authorized read confirms our draft.
			const current = await filtersRead({ client, path, signal: session.signal })
			session.check()
			if (
				current.data.id !== id ||
				current.data.owner?.id !== session.user.id ||
				replacements(d, draft(current.data)).length
			)
				throw new Failure(409)
			snapshot = current.data
		} else {
			if (error || !response?.ok || !data) throw error ?? new Failure(500)
			snapshot = data
		}
		next = projectID(id)
	} else {
		const { data } = await filtersCreate({ client, body: fields(d) })
		next = projectID(data.id!)
	}
	session.check()
	if (id)
		for (const key of ['board', 'views', 'saved-filter']) {
			const queryKey = [key, projectID(id)]
			await session.cache.cancelQueries({ queryKey })
			void session.cache.invalidateQueries({ queryKey, refetchType: 'none' })
		}
	// A newly opened editor captures its initial value exactly once. Publish the
	// authoritative revision before navigation, even when revalidation is slow.
	if (snapshot && next) session.cache.setQueryData(['saved-filter', next], snapshot)
	await session.cache.invalidateQueries({ queryKey: ['projects'] })
	session.check()
	return next ? '/projects/' + next : '/filters'
}
