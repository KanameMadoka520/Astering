import type { Session } from '../core/session'
import type { NoteCommand } from '../speech/language/noteCommand'
import { directorySize, target, type NoteScope } from './link'

interface Results {
	items: readonly { id?: number; title?: string; matched_segment_id?: number }[]
	pages: number
}
export type BrowseNotes = (page: number) => Promise<Results>
type Selection = {
	page: number
	active: number
	visible: Results
	load: BrowseNotes
	current: () => boolean
	section?: NoteScope
}
type Reader = () => Selection | undefined

// An open library is authoritative. Never fall back to another account's
// directory or an unfiltered fetch when search is pending or unavailable.
const readers = new WeakMap<Session, Reader>()

export function attachDirectory(session: Session, read: Reader, life: AbortSignal) {
	if (life.aborted) return
	readers.set(session, read)
	life.addEventListener(
		'abort',
		() => {
			if (readers.get(session) === read) readers.delete(session)
		},
		{ once: true },
	)
}

const valid = (page: number) => Number.isSafeInteger(page) && page >= 1 && page <= 10000

export async function locateNote(
	command: NoteCommand,
	session: Session,
	inside: boolean,
	list: BrowseNotes,
	check: () => void,
) {
	check()
	const read = inside ? readers.get(session) : undefined
	const scope = read?.()
	if (inside && !scope) return
	const page = scope?.page ?? 1
	const load = async (n: number) => {
		if (!valid(n) || (scope && n > scope.visible.pages)) return
		if (scope && n === page) return scope.visible
		const data = await (scope?.load ?? list)(n)
		check()
		if (n > data.pages) return
		return data
	}
	const current = () => !inside || (read === readers.get(session) && scope?.current())
	if (command.kind === 'notePage' || (command.kind === 'noteStep' && command.unit === 'page')) {
		const next = command.kind === 'notePage' ? command.page : page + command.direction
		const data = await load(next)
		if (current() && data?.items.length)
			return { path: target(0, next, undefined, undefined, scope?.section), page: 'notes' as const }
		return
	}
	const data = await load(page)
	if (!current() || !data?.items.length) return
	let position: number
	if (command.kind === 'noteIndex') {
		if (!Number.isSafeInteger(command.position) || command.position < 1) return
		position = command.position - 1
	} else {
		const index = scope?.active ? data.items.findIndex((n) => n.id === scope.active) : -1
		if (scope?.active && index < 0) return
		position = index + command.direction
	}
	// /lookup returns a single, potentially long page. On the final page
	// use the fixed list size so that "previous" reaches the previous tail.
	const size = data.pages === 1 ? data.items.length : directorySize
	const next = page + Math.floor(position / size)
	if (next < 1 || next > data.pages) return
	const results = next === page ? data : await load(next)
	const item = results?.items[((position % size) + size) % size]
	if (!current() || !item?.id || !Number.isSafeInteger(item.id) || item.id < 1) return
	return {
		path: target(item.id, next, item.matched_segment_id, undefined, scope?.section),
		page: 'note' as const,
		label: item.title,
	}
}
