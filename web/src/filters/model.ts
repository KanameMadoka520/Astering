import type { SavedFilter, Project, SavedFilterWritable, JsonPatchOp } from '@sdk/types.gen'

export const filterID = (project: number) => -project - 1
export const projectID = (id: number) => -id - 1
export const listing = (projects: Project[], search: string) =>
	projects
		.filter((p) => (p.id ?? 0) < -1 && (p.title ?? '').toLowerCase().includes(search.trim().toLowerCase()))
		.sort(
			(a, b) =>
				Number(!!b.is_favorite) - Number(!!a.is_favorite) ||
				(b.updated ?? '').localeCompare(a.updated ?? '') ||
				(b.id ?? 0) - (a.id ?? 0),
		)
export function draft(filter?: SavedFilter) {
	const rules = filter?.filters
	return {
		title: filter?.title ?? '',
		description: filter?.description ?? '',
		favorite: !!filter?.is_favorite,
		filter: rules?.filter ?? 'done = false',
		term: rules?.s ?? '',
		nulls: !!rules?.filter_include_nulls,
		sort: (rules?.sort_by ?? []).map((field, index) => ({ field, order: rules?.order_by?.[index] ?? 'asc' })),
	}
}
export type Draft = ReturnType<typeof draft>
export function fields(d: Draft): SavedFilterWritable {
	return {
		title: d.title.trim(),
		description: d.description,
		is_favorite: d.favorite,
		filters: {
			filter: d.filter.trim(),
			s: d.term.trim(),
			filter_include_nulls: d.nulls,
			sort_by: d.sort.map((k) => k.field),
			order_by: d.sort.map((k) => k.order),
		},
	}
}
// Compare the values that the API would receive. An unchanged field may
// contain legacy whitespace or optional values that must survive a rename.
export function replacements(d: Draft, initial: Draft): JsonPatchOp[] {
	const next = fields(d)
	const previous = fields(initial)
	const result: JsonPatchOp[] = []
	for (const key of ['title', 'description', 'is_favorite', 'filters'] as const) {
		const same =
			key === 'filters'
				? JSON.stringify(next.filters) === JSON.stringify(previous.filters)
				: next[key] === previous[key]
		if (!same) result.push({ op: 'replace', path: '/' + key, value: next[key] })
	}
	return result
}
export function changes(d: Draft, initial: Draft, updated: string): JsonPatchOp[] {
	const edits = replacements(d, initial)
	return edits.length ? [{ op: 'test', path: '/updated', value: updated }, ...edits] : []
}
export function titleLength(d: Draft) {
	return Array.from(d.title.trim()).length
}
export function presets(zh: boolean, user: string) {
	const mine = 'assignees = ' + JSON.stringify(user)
	return [
		[zh ? '待办' : 'Open', 'done = false'],
		[zh ? '分给我的' : 'Assigned to me', 'done = false && ' + mine],
		[zh ? '今天截止' : 'Due today', 'done = false && due_date >= now/d && due_date < now+1d/d'],
		[zh ? '已逾期' : 'Overdue', 'done = false && due_date < now'],
		[zh ? '优先处理' : 'High priority', 'done = false && priority >= 3'],
		[zh ? '最近完成' : 'Recently done', 'done = true && done_at >= now-7d'],
	]
}
export const sorts = [
	['due_date', '截止时间', 'Due date'],
	['priority', '优先级', 'Priority'],
	['updated', '最近更新', 'Updated'],
	['title', '标题', 'Title'],
	['created', '创建时间', 'Created'],
	['done', '完成状态', 'Done'],
	['done_at', '完成时间', 'Completed at'],
	['percent_done', '进度', 'Progress'],
	['position', '位置', 'Position'],
	['start_date', '开始时间', 'Starts'],
	['end_date', '结束时间', 'Ends'],
	['index', '编号', 'Number'],
]
