import { filtersRead, filtersCreate, patchFiltersRead, filtersDelete } from '@sdk/sdk.gen'
import { createQuery } from '@tanstack/svelte-query'
import type { SavedFilter } from '@sdk/types.gen'
import { changes, fields, type Draft, filterID, projectID } from './model'
import type { Session } from '../core/session'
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
		const { data } = await patchFiltersRead({ client, path: { filter: id }, body: changes(d, old.updated) })
		snapshot = data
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
