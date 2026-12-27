import type { Project } from '@sdk/types.gen'
import type { Session } from '../core/session'
type Lifetime = Pick<Session, 'signal' | 'guest'>

export const sectionSize = 18
export function catalogRows(rows: Project[], archived: boolean, pinned: boolean, text: string) {
	const term = text.trim().toLowerCase()
	const id = /^#[1-9]\d*$/.test(term) ? Number(term.slice(1)) : null
	return rows.filter(
		(row) =>
			!!row.is_archived === archived &&
			(!pinned || row.is_favorite) &&
			(id !== null
				? row.id === id
				: !term || [row.identifier, row.title].join(' ').toLowerCase().includes(term)),
	)
}

// This page's query can contain personal details. Keep it only in this tab's
// live session, never in the URL or history.state. The inert marker identifies
// this exact history entry, even after the forward stack was replaced.
type Place = {
	id: number
	text: string
	archived: boolean
	pinned: boolean
	compact: boolean
	recent: boolean
}
const visits = new WeakMap<Lifetime, Map<string, Place>>()
export function saveCatalog(s: Lifetime, place: Place) {
	if (s.signal.aborted || s.guest) return
	try {
		const key = Array.from(crypto.getRandomValues(new Uint32Array(2))).join('.')
		history.replaceState({ ...history.state, asteringCatalog: key }, '')
		const pages = visits.get(s) ?? new Map<string, Place>()
		pages.set(key, place)
		if (pages.size > 12) pages.delete(pages.keys().next().value!)
		visits.set(s, pages)
	} catch {
		/* History changes may be unavailable in restricted browsers. */
	}
}
export function catalogPlace(s: Lifetime, projects: Project[], compact: boolean) {
	if (s.signal.aborted || s.guest) return
	const pages = visits.get(s)
	if (!pages) return
	const key = history.state?.asteringCatalog
	const place = pages.get(key)
	if (!place || place.compact !== compact) return
	pages.delete(key)
	return projects.some((p) => p.id === place.id) ? place : undefined
}
