import { sourceWritable } from '../filters/access'
import type { Card, Lane } from './hierarchy'
import type { BoardProps, Lang, Task } from './types'
import type { Label } from './i18n'

export type Filters = {
	query: string
	status: 'all' | 'open' | 'done' | 'overdue'
	mine: boolean
	high: boolean
	sort: 'original' | 'priority' | 'due' | 'title'
}

export function defaults(): Filters {
	return { query: '', status: 'all', mine: false, high: false, sort: 'original' }
}

export function hasFilters(filters: Filters) {
	const { query, status, mine, high, sort } = filters
	return Boolean(query.trim() || status !== 'all' || mine || high || sort !== 'original')
}

export function completed(task: Task) {
	return task.routine?.enabled
		? Boolean(task.routine.completed_period ?? task.routine.completed_today)
		: Boolean(task.done)
}

export function quickTitles(draft: string) {
	return draft
		.split(/\r\n?|\n/)
		.map((line) => line.trim())
		.filter(Boolean)
}

export function remainingSlots(lane: Lane) {
	return (lane.limit ?? 0) > 0 ? Math.max(0, lane.limit! - (lane.count ?? lane.tasks?.length ?? 0)) : Infinity
}

export function isFull(lane: Lane) {
	return remainingSlots(lane) === 0
}

export function ownsColumns(props: BoardProps) {
	const scope = props.scope
	if (!scope || props.session?.guest || props.identityType === 2) return false
	return (
		scope.project < -1 &&
		scope.project === props.project.id &&
		scope.user === props.userId &&
		scope.user > 0 &&
		!props.project.is_archived
	)
}

export function writable(props: BoardProps) {
	return (props.project.id ?? 0) > 0 && !props.project.is_archived && (props.project.max_permission ?? 0) >= 1
}

export function canUpdate(props: BoardProps, task: Task) {
	if (props.project.is_archived) return false
	if ('max_permission' in task && task.max_permission === 0) return false
	if (props.project.id === -1) {
		const scope = props.scope
		return (
			!!scope &&
			scope.project === -1 &&
			!props.session?.guest &&
			props.identityType !== 2 &&
			scope.user > 0 &&
			scope.user === props.userId &&
			sourceWritable(scope.sources.get(task.project_id!), task)
		)
	}
	if (ownsColumns(props)) return sourceWritable(props.scope?.sources.get(task.project_id!), task)
	return writable(props) && props.project.id! > 0 && task.project_id === props.project.id
}

export function blockedMove(props: BoardProps, task: Task, from: number, to: Lane): Label | null {
	if (
		!canUpdate(props, task) ||
		(!writable(props) && !ownsColumns(props)) ||
		props.view.bucket_configuration_mode !== 'manual'
	) {
		return 'forbidden'
	}
	if (from === to.id) return null
	if (isFull(to)) return 'full'
	if (task.routine?.enabled && to.id === props.view.done_bucket_id) return 'noRoutine'
	return null
}

export function dueTime(task: Task) {
	const value = task.due_date
	if (!value || value.startsWith('0001-01-01')) return Infinity
	const epoch = Date.parse(value)
	return Number.isFinite(epoch) ? epoch : Infinity
}

export function safeColor(value?: string) {
	return value && /^[A-Fa-f0-9]{6}$/.test(value) ? '#' + value : undefined
}

export function filterCards(cards: Card[], filters: Filters, userId: number, now: number, lang: Lang) {
	if (!hasFilters(filters)) return cards
	const { status, mine, high, sort } = filters
	const term = filters.query.trim().toLowerCase()
	const selected = cards.filter((task) => {
		if (status === 'done' && !completed(task)) return false
		if (status === 'open' && completed(task)) return false
		if (status === 'overdue' && (completed(task) || dueTime(task) >= now)) return false
		if (high && (task.priority ?? 0) < 3) return false
		if (mine && !task.assignees?.some((person) => person.id === userId)) return false
		return (
			!term ||
			[
				task.title,
				task.identifier,
				'#' + task.id,
				...(task.labels ?? []).map((label) => label.title),
				...(task.assignees ?? []).flatMap((person) => [person.name, person.username]),
			].some((value) => value?.toLowerCase().includes(term))
		)
	})
	if (sort === 'priority') selected.sort((a, b) => (b.priority ?? 0) - (a.priority ?? 0))
	if (sort === 'due') selected.sort((a, b) => dueTime(a) - dueTime(b))
	if (sort === 'title') {
		const collator = new Intl.Collator(lang, { numeric: true })
		selected.sort((a, b) => collator.compare(a.title ?? '', b.title ?? ''))
	}
	return selected
}

/** Compute the real anchor using array order, not DOM siblings. Virtual rows can be unmounted. */
export function dropAnchor(tasks: Card[], offset: number, moving: number, more: boolean) {
	const current = tasks.findIndex((task) => task.id === moving)
	if (offset < 0 || offset > tasks.length) return null
	if (current === offset || (current >= 0 && current + 1 === offset)) return null
	return tasks[offset]?.id ?? (more ? undefined : 0)
}
