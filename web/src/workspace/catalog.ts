import type { Project } from '@sdk/types.gen'
import type { Session } from '../core/session'
type Lifetime = Pick<Session, 'signal' | 'guest'>

export const sectionSize = 18
export const projectStatuses = ['active', 'completed', 'archived', 'all'] as const
export type ProjectStatus = (typeof projectStatuses)[number]

export function catalogStats(rows: Project[]) {
	const counts = { active: 0, completed: 0, archived: 0, all: rows.length }
	let overlap = false
	for (const { is_archived, is_completed } of rows) {
		if (!is_archived && !is_completed) counts.active++
		if (is_archived) counts.archived++
		if (is_completed) counts.completed++
		if (is_archived && is_completed) overlap = true
	}
	return { counts, overlap }
}

function matchesStatus(row: Project, status: ProjectStatus) {
	switch (status) {
		case 'active':
			return !row.is_archived && !row.is_completed
		case 'completed':
			return !!row.is_completed
		case 'archived':
			return !!row.is_archived
		case 'all':
			return true
	}
}

export function catalogRows(
	rows: Project[],
	status: ProjectStatus,
	pinned: boolean,
	text: string,
	displayName?: (project: Project) => string | undefined,
) {
	const term = text.trim().toLowerCase()
	const id = /^#[1-9]\d*$/.test(term) ? Number(term.slice(1)) : null
	return rows.filter(
		(row) =>
			matchesStatus(row, status) &&
			(!pinned || row.is_favorite) &&
			(id !== null
				? row.id === id
				: !term ||
					[row.identifier, row.title, displayName?.(row)].join(' ').toLowerCase().includes(term) ||
					(row.description ?? '')
						.replace(/<[^>]*>/g, ' ')
						.toLowerCase()
						.includes(term)),
	)
}

function statusKey(user: number) {
	return 'astering.ui.person.' + user + '.projectStatus'
}

export function readProjectStatus(user?: number): ProjectStatus {
	if (!user) return 'active'
	try {
		const value = localStorage.getItem(statusKey(user))
		return projectStatuses.find((status) => status === value) ?? 'active'
	} catch {
		return 'active'
	}
}

export function writeProjectStatus(status: ProjectStatus, user?: number) {
	if (!user) return
	try {
		localStorage.setItem(statusKey(user), status)
	} catch {
		/* Status still changes in this view when storage is denied. */
	}
}

// This page's query can contain personal details. Keep it only in this tab's
// live session, never in the URL or history.state. The inert marker identifies
// this exact history entry, even after the forward stack was replaced.
type Place = {
	id: number
	text: string
	status: ProjectStatus
	pinned: boolean
	compact: boolean
	recent?: boolean
	virtualPage?: number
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
export function catalogPlace(
	s: Lifetime,
	projects: Project[],
	compact: boolean,
	virtualProjects: Project[] = [],
) {
	if (s.signal.aborted || s.guest) return
	const pages = visits.get(s)
	if (!pages) return
	const key = history.state?.asteringCatalog
	const place = pages.get(key)
	if (!place || place.compact !== compact) return
	pages.delete(key)
	const choices = place.id > 0 ? projects : virtualProjects
	return choices.some((p) => p.id === place.id) ? place : undefined
}
