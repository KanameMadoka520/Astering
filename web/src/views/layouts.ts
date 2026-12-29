import type { ProjectView, ProjectViewWritable, Bucket, JsonPatchOp } from '@sdk/types.gen'
import * as api from '@sdk/sdk.gen'
import type { Session } from '../core/session'

export const kinds = ['kanban', 'list', 'table', 'gantt'] as const
export function movedPosition(views: ProjectView[], index: number, offset: number) {
	const target = index + offset
	if (
		!offset ||
		!Number.isInteger(target) ||
		index < 0 ||
		index >= views.length ||
		target < 0 ||
		target >= views.length
	)
		return undefined
	const before = views[offset < 0 ? target - 1 : target]?.position
	const after = views[offset < 0 ? target : target + 1]?.position
	const position =
		before === undefined ? (after ?? 0) - 100 : after === undefined ? before + 100 : before / 2 + after / 2
	if (
		Number.isFinite(position) &&
		(before === undefined || position > before) &&
		(after === undefined || position < after)
	)
		return position
}
export function initialize(view: ProjectView, last = 0) {
	return {
		title: view.title ?? '',
		view_kind: view.view_kind ?? 'kanban',
		position: view.position ?? last + 100,
		mode: view.bucket_configuration_mode === 'filter' ? ('filter' as const) : ('manual' as const),
		search: view.filter?.s ?? '',
		filter: view.filter?.filter ?? '',
		include: view.filter?.filter_include_nulls ?? false,
		defaultId: view.default_bucket_id ?? 0,
		doneId: view.done_bucket_id ?? 0,
		columns: (view.bucket_configuration ?? []).map((c) => ({
			title: c.title ?? '',
			filter: {
				...c.filter,
				filter: c.filter?.filter ?? '',
				filter_include_nulls: c.filter?.filter_include_nulls ?? false,
			},
		})),
	}
}
export type Layout = ReturnType<typeof initialize>
export function serialize(form: Layout, before: ProjectView): ProjectViewWritable {
	const board = form.view_kind === 'kanban'
	return {
		title: form.title.trim(),
		view_kind: form.view_kind,
		position: form.position,
		bucket_configuration_mode: board ? form.mode : 'none',
		default_bucket_id: form.defaultId,
		done_bucket_id: form.doneId,
		bucket_configuration: form.columns.length
			? form.columns.map((c) => ({
					title: c.title.trim(),
					filter: { ...c.filter, filter: c.filter.filter.trim() },
				}))
			: null,
		...(before.filter || form.search.trim() || form.filter.trim() || form.include
			? {
					filter: {
						...before.filter,
						s: form.search.trim(),
						filter: form.filter.trim(),
						filter_include_nulls: form.include,
					},
				}
			: {}),
	}
}
export function layoutValues(form: Layout, view: ProjectView) {
	const { filter, ...fields } = serialize(form, view)
	return JSON.stringify({
		...fields,
		filter: {
			s: filter?.s ?? '',
			filter: filter?.filter ?? '',
			filter_include_nulls: filter?.filter_include_nulls ?? false,
			sort_by: filter?.sort_by ?? [],
			order_by: filter?.order_by ?? [],
		},
	})
}
export async function persist(session: Session, pid: number, before: ProjectView, draft: Layout) {
	const opts = { client: session.client, signal: session.signal }
	const fields = serialize(draft, before)
	if (!before.id) {
		return (await api.projectViewsCreate({ ...opts, path: { project: pid }, body: fields })).data
	}
	const body: JsonPatchOp[] = before.updated ? [{ op: 'test', path: '/updated', value: before.updated }] : []
	const old = serialize(initialize(before), before)
	for (const [key, value] of Object.entries(fields)) {
		if (JSON.stringify(Reflect.get(old, key)) !== JSON.stringify(value)) {
			// Protect rule edits when two updates share a timestamp tick.
			if ((key === 'filter' || key === 'bucket_configuration') && before[key] !== undefined)
				body.push({ op: 'test', path: '/' + key, value: before[key] })
			// Older timestamps can have one-second precision. Guard an explicit
			// role by ID as well when the service returned one.
			if (key === 'default_bucket_id' || key === 'done_bucket_id') {
				const previous = before[key]
				if (previous !== undefined && previous !== null)
					body.push({ op: 'test', path: '/' + key, value: previous })
			}
			body.push({ op: 'replace', path: '/' + key, value })
		}
	}
	if (!body.some((op) => op.op === 'replace')) return before
	return (await api.patchProjectViewsRead({ ...opts, path: { project: pid, view: before.id }, body })).data
}
export function columns(session: Session, project: number, view?: number) {
	return {
		queryKey: ['columns', project, view],
		enabled: !!view,
		queryFn: async ({ signal }: { signal: AbortSignal }) => {
			const list: Bucket[] = []
			for (let page = 1; ; page++) {
				const { data } = await api.bucketsList({
					client: session.client,
					path: { project, view: view! },
					signal,
					query: { page, per_page: 50 },
				})
				session.check()
				list.push(...(data.items ?? []))
				if (!data.items?.length || page >= (data.total_pages ?? 1)) return list
			}
		},
	}
}
