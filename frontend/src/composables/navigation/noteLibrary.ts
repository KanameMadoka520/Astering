import {queryClient} from '@/client/queryClient'
import {notesQuery, type NoteFilters, type NoteSummary} from '@/client/queries/notes'
import type {Paginated} from '@/client/queries/pagination'
import type {NoteCommand, NoteSection} from '@/helpers/navigation/noteCommand'
import type {Choice} from '@/helpers/navigation/resolve'

export type NoteScope = {
	kind: 'notes'
	page: () => number
	note: () => number
	ready: () => boolean
	filters: () => NoteFilters
	visible: () => Paginated<NoteSummary> | undefined
	section: (section: NoteSection, signal: AbortSignal, segmentId?: number) => Promise<boolean>
	scroller: () => HTMLElement | undefined
}

// Prefer what is actually displayed (including pins and filters). Resolve
// positions, never database IDs guessed by the recognizer. Fetch at most two
// pages even for "the 42nd note".
export async function resolveNotePosition(command: NoteCommand, scope: NoteScope | undefined, check: () => void): Promise<Choice | undefined> {
	const current = scope?.page() ?? 1
	const filters = scope?.filters() ?? {}
	const visible = scope?.visible()
	async function load(page: number) {
		check()
		const data = page === current && visible
			? visible
			: await queryClient.fetchQuery(notesQuery(filters, page))
		check()
		if (scope && (scope.page() !== current || filters !== scope.filters())) return
		return data
	}
	const page = command.kind === 'notePage' ? command.page
		: command.kind === 'noteStep' && command.unit === 'page' ? current + command.direction : current
	if (page < 1) return
	const data = await load(page)
	if (!data?.items.length) return
	if (command.kind === 'notePage' || command.kind === 'noteStep' && command.unit === 'page') {
		return {
			page: 'notes',
			route: {
				name: 'notes',
				query: {page: String(page)},
			},
		}
	}
	let position: number
	if (command.kind === 'noteIndex') {
		position = command.position - 1
	} else {
		const id = scope?.note()
		const index = id ? data.items.findIndex(n => n.id === id) : -1
		if (id && index < 0) return
		position = index + command.direction
	}
	const size = data.per_page || data.items.length
	const destination = page + Math.floor(position / size)
	if (destination < 1 || destination > (data.total_pages || 1)) return
	const selected = destination === page ? data : await load(destination)
	const item = selected?.items[((position % size) + size) % size]
	if (!item) return
	return {
		page: 'note',
		label: item.title,
		route: {
			name: 'notes.detail',
			params: {noteId: item.id},
			query: destination > 1 ? {page: String(destination)} : {},
		},
	}
}
