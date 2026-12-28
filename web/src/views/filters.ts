import type { ProjectView, Lang } from '../board/types'
import type { ProjectViewTasksListData } from '@sdk/types.gen'
import { dateShift, isDay } from './schedule'
import { readRule, writeRule, type Rule } from './rule'

export const fields = {
	position: ['手动顺序', 'Manual order'],
	index: ['编号', 'Number'],
	title: ['标题', 'Title'],
	done: ['状态', 'Status'],
	priority: ['优先级', 'Priority'],
	due_date: ['截止', 'Due'],
	start_date: ['开始', 'Start'],
	end_date: ['结束', 'End'],
	percent_done: ['进度', 'Progress'],
	done_at: ['完成时间', 'Completed'],
	created: ['创建时间', 'Created'],
	updated: ['更新时间', 'Updated'],
} as const
export type Field = keyof typeof fields
export const columns = {
	index: fields.index,
	done: fields.done,
	project: ['项目', 'Project'],
	title: fields.title,
	priority: fields.priority,
	labels: ['标签', 'Labels'],
	assignees: ['负责人', 'Assignees'],
	commentCount: ['评论', 'Comments'],
	dueDate: fields.due_date,
	startDate: fields.start_date,
	endDate: fields.end_date,
	percentDone: fields.percent_done,
	doneAt: fields.done_at,
	created: fields.created,
	updated: fields.updated,
	createdBy: ['创建者', 'Created by'],
} as const
export type Column = keyof typeof columns
export const columnKeys = Object.keys(columns) as Column[]
const byColumn: Partial<Record<Column, Field>> = {
	dueDate: 'due_date',
	startDate: 'start_date',
	endDate: 'end_date',
	percentDone: 'percent_done',
	doneAt: 'done_at',
}
export const fieldFor = (key: Column): Field | undefined =>
	byColumn[key] ?? (Object.hasOwn(fields, key) ? (key as Field) : undefined)
export const fieldKeys = Object.keys(fields) as Field[]
export const defaultColumns: Column[] = ['index', 'done', 'title', 'labels', 'assignees', 'dueDate']
export type Kind = 'table' | 'list' | 'gantt'
export type Order = 'asc' | 'desc'
export type Pair = { field: Field; order: Order }
export function ordered(params: Pair & { more?: Pair[] }): Pair[] {
	return [{ field: params.field, order: params.order }, ...(params.more ?? [])]
}
export function headerSort(params: Pair & { more?: Pair[] }, field: Field, append: boolean) {
	const current = ordered(params)
	const previous = current.find((p) => p.field === field)?.order
	const next = append ? current : []
	const i = next.findIndex((p) => p.field === field)
	if (previous === 'asc') {
		if (i >= 0) next.splice(i, 1)
	} else {
		const order: Order = previous === 'desc' ? 'asc' : 'desc'
		if (i >= 0) next[i] = { field, order }
		else next.push({ field, order })
	}
	const [main, ...more] = next
	return { field: main?.field ?? 'position', order: main?.order ?? 'asc', more }
}
export type Mode = 'all' | 'open' | 'done'
export type Params = Rule & {
	page: number
	status: Mode
	more?: Pair[]
	field: Field
	order: Order
	dateFrom: string
	dateTo: string
	showTasksWithoutDates: boolean
}
export function forcedStatus(view: ProjectView) {
	const clause = view.filter?.filter?.trim()
	return clause === 'done = true' ? 'done' : clause === 'done = false' ? 'open' : undefined
}
export function preferences(storage: () => Pick<Storage, 'getItem' | 'setItem'>, user: number, view: number) {
	const key = 'astering-table:v1:' + user + ':' + view
	const list = 'astering-list:v1:' + user + ':' + view
	const read = (name: string) => {
		try {
			return JSON.parse(storage().getItem(name) ?? 'null')
		} catch {
			return null
		}
	}
	const current = read(key)
	const legacy = read('tableViewColumns')
	const visible = Array.isArray(current?.columns)
		? columnKeys.filter((k) => current.columns.includes(k))
		: legacy && typeof legacy === 'object' && columnKeys.some((k) => typeof legacy[k] === 'boolean')
			? columnKeys.filter((k) => legacy[k])
			: defaultColumns
	const sort = current?.sort ?? read('tableViewSortBy')
	const listKey = 'astering-list-order:v1:' + user + ':' + view
	const stored = read(listKey)
	const listOrder: Pair | undefined =
		typeof stored?.field === 'string' &&
		Object.hasOwn(fields, stored.field) &&
		(stored.order === 'asc' || (stored.order === 'desc' && stored.field !== 'position'))
			? { field: stored.field, order: stored.order }
			: undefined
	function save(columns: Column[], field: Field, order: Order, more: Pair[] = []) {
		try {
			storage().setItem(
				key,
				JSON.stringify({
					columns,
					sort: Object.fromEntries(ordered({ field, order, more }).map((p) => [p.field, p.order])),
				}),
			)
		} catch {
			/* Current tab still retains user choices. */
		}
	}
	const [main, ...more] = Object.entries(sort ?? {}).flatMap<Pair>(([key, value]) =>
		Object.hasOwn(fields, key) && (value === 'asc' || value === 'desc')
			? [{ field: key as Field, order: value }]
			: [],
	)
	return {
		columns: visible.length ? visible : defaultColumns,
		grouped: read(list) !== false,
		listOrder,
		saveListOrder(field: Field, order: Order) {
			try {
				storage().setItem(listKey, JSON.stringify({ field, order }))
			} catch {
				/* The URL still reflects this tab's explicit choice. */
			}
		},
		saveGrouping(enabled: boolean) {
			try {
				storage().setItem(list, JSON.stringify(enabled))
			} catch {
				/* The page still keeps this display mode. */
			}
		},
		field: main?.field ?? 'index',
		order: main?.order ?? 'desc',
		more,
		save,
	}
}
export const direction = (f: Field): Order =>
	['updated', 'index', 'created', 'priority', 'percent_done', 'done_at'].includes(f) ? 'desc' : 'asc'
export function initial(
	kind: Kind,
	today: string,
	view: ProjectView,
	table: Pair & { more?: Pair[]; listOrder?: Pair },
): Params {
	const saved: Pair[] =
		(view.project_id ?? 0) < -1 && kind !== 'gantt'
			? (view.filter?.sort_by ?? []).flatMap((key, i) =>
					Object.hasOwn(fields, key)
						? [
								{
									field: key as Field,
									order: view.filter?.order_by?.[i] === 'desc' ? ('desc' as const) : ('asc' as const),
								},
							]
						: [],
				)
			: []
	const personal = kind === 'list' && (view.project_id ?? 0) > 0 ? table.listOrder : undefined
	const field = kind === 'table' ? table.field : kind === 'list' ? 'position' : 'start_date'
	return {
		field: saved[0]?.field ?? personal?.field ?? field,
		order: saved[0]?.order ?? personal?.order ?? (kind === 'table' ? table.order : 'asc'),
		more: saved.length ? saved.slice(1) : kind === 'table' ? table.more : undefined,
		status: forcedStatus(view) ?? 'all',
		page: 1,
		q: '',
		expression: '',
		includeNulls: false,
		dateFrom: dateShift(today, -15),
		dateTo: dateShift(today, 55),
		showTasksWithoutDates: false,
	}
}
export function parse(params: URLSearchParams, defaults: Params): Params {
	const out = { ...defaults, ...readRule(params) }
	const page = Number(params.get('page'))
	if (Number.isSafeInteger(page) && page > 0 && page < 10_000_000) out.page = page
	const status = params.get('status')
	if (defaults.status === 'all' && (status === 'open' || status === 'done')) out.status = status
	// Shared .81 links use sort=field:direction. Never infer secondary fields from stored preferences.
	const legacy = /^([a-z_]+):(asc|desc)$/.exec(params.get('sort') ?? '')
	const sort = params.get('sort_by') ?? legacy?.[1]
	const order = params.has('sort_by') ? params.get('order_by') : legacy?.[2]
	if (sort && Object.hasOwn(fields, sort)) {
		out.field = sort as Field
		out.order =
			out.field === 'position' ? 'asc' : order === 'desc' || order === 'asc' ? order : direction(out.field)
		const dirs = params.getAll('order_by')
		const used = new Set([sort])
		out.more = params
			.getAll('sort_by')
			.slice(1, fieldKeys.length)
			.flatMap<Pair>((key, i) => {
				if (used.has(key) || !Object.hasOwn(fields, key)) return []
				used.add(key)
				return [{ field: key as Field, order: dirs[i + 1] === 'desc' ? 'desc' : 'asc' }]
			})
	}
	const from = params.get('dateFrom'),
		to = params.get('dateTo')
	if (from && to && isDay(from) && isDay(to) && from <= to) {
		out.dateFrom = from
		out.dateTo = to
	}
	out.showTasksWithoutDates = params.get('showTasksWithoutDates') === 'true'
	return out
}
export function viewPath(project: number, view: number, kind: Kind, params: Params) {
	const query = new URLSearchParams()
	if (params.page > 1) query.set('page', String(params.page))
	if (kind === 'gantt') {
		if (params.q) query.set('q', params.q)
		query.set('dateFrom', params.dateFrom)
		query.set('dateTo', params.dateTo)
		if (params.showTasksWithoutDates) query.set('showTasksWithoutDates', 'true')
	} else {
		writeRule(query, params)
		if (params.status !== 'all') query.set('status', params.status)
		query.set('sort_by', params.field)
		query.set('order_by', params.order)
		if (kind === 'table' || project < -1)
			for (const extra of params.more ?? []) {
				query.append('sort_by', extra.field)
				query.append('order_by', extra.order)
			}
	}
	return '/projects/' + project + '/' + view + '?' + query
}
export function labelFor(view: ProjectView, lang: Lang) {
	const kind = view.view_kind
	const names = {
		table: ['表格', 'Table'],
		list: ['列表', 'List'],
		kanban: ['看板', 'Kanban'],
		gantt: ['甘特图', 'Gantt'],
	}
	const name = view.title?.trim()
	if (!kind) return name || '#' + view.id
	if (!name || name.toLowerCase() === kind || names[kind].includes(name))
		return names[kind][lang === 'zh-CN' ? 0 : 1]
	return name
}
/** .81 combines view-level filters with the query. Sorting always happens before pagination. */
export function taskParams(
	kind: Kind,
	params: Params,
	zone: string,
	grouped = false,
): NonNullable<ProjectViewTasksListData['query']> {
	const { q, status, field, order, page, dateFrom: a, dateTo: b, showTasksWithoutDates } = params
	const base = { page, per_page: 50, q: q || undefined, filter_timezone: zone }
	if (kind === 'gantt') {
		const tomorrow = dateShift(b, 1)
		const allDay = '(all_day = true && all_day_start < "' + tomorrow + '" && all_day_end > "' + a + '")'
		const inside = (key: string) => '(' + key + ' >= "' + a + '" && ' + key + ' < "' + tomorrow + '")'
		const spanning = (key: string) =>
			'(start_date != null && start_date <= "' + a + '" && ' + key + ' >= "' + b + '")'
		const dates = [
			inside('start_date'),
			inside('end_date'),
			inside('due_date'),
			spanning('end_date'),
			spanning('due_date'),
			allDay,
		]
		if (showTasksWithoutDates)
			dates.push('(all_day = false && start_date = null && end_date = null && due_date = null)')
		return {
			...base,
			sort_by: ['start_date', 'done', 'id'],
			order_by: ['asc', 'asc', 'desc'],
			expand: ['subtasks'],
			filter: '(' + dates.join(' || ') + ')',
			filter_include_nulls: false,
		}
	}
	const statusClause = status === 'all' ? '' : 'done = ' + String(status === 'done')
	const filter =
		params.expression && statusClause
			? '(' + params.expression + ') && ' + statusClause
			: params.expression || statusClause
	return {
		...base,
		sort_by: kind === 'table' || params.more?.length ? ordered(params).map((p) => p.field) : [field],
		order_by: kind === 'table' || params.more?.length ? ordered(params).map((p) => p.order) : [order],
		expand:
			kind === 'list' && grouped
				? ['subtasks', 'comment_count', 'is_unread']
				: ['comment_count', 'is_unread'],
		filter: filter || undefined,
		filter_include_nulls: params.includeNulls || undefined,
	}
}
