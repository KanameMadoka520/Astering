import { mixedQuery, projectID, labelIDs, type Limits } from './mixed'
import type { Lang, Project, Task } from '../board/types'
import { projectURL } from '../core/navigation.svelte'
import type { Session } from '../core/session'
import { labelsList, tasksList, projectTasksList, tasksRead, tasksReadByIndex, teamsList } from '@sdk/sdk.gen'

export const prefixes = (mode: unknown) =>
	mode === 'todoist' ? { project: '#', team: '+', label: '@' } : { project: '+', team: '@', label: '*' }
type Join = 'task' | 'team' | 'project' | 'label' | 'jump' | 'new' | 'help'
export type Hit = {
	key: string
	kind: Join
	title: string
	sub?: string
	href?: string
	label?: number
	done?: boolean
}
export type Scope = 'all' | 'tasks' | 'projects' | 'teams' | 'labels'
export type Filter = { id: number; title: string }
export function lookup(
	raw: string,
	scope: Scope,
	mode: unknown,
): { scope: Scope; text: string; limits?: Limits } {
	const text = raw.trim()
	if (scope !== 'all') return { scope, text }
	const prefix = prefixes(mode)
	const mixed = mixedQuery(text, prefix)
	if (mixed) return mixed
	const word = text
		.slice(1)
		.trim()
		.replace(/^"([^"]+)"$/, '$1')
		.replace(/^'([^']+)'$/, '$1')
	if (text.startsWith(prefix.project)) return { scope: 'projects' as const, text: word }
	if (text.startsWith(prefix.team)) return { scope: 'teams' as const, text: word }
	if (text.startsWith(prefix.label)) return { scope: 'labels' as const, text: word }
	return { scope, text }
}
export function matchingProjects(
	items: Project[],
	text: string,
	settings?: Session['user']['settings'],
	page = 1,
	take = 20,
): Results {
	const needle = text.toLowerCase()
	const found: Hit[] = []
	let skip = Math.max(0, page - 1) * take
	for (const item of items) {
		if (!item.id || item.id <= 0) continue
		const title = item.title || '#' + item.id
		const sub = item.identifier || '#' + item.id
		if (needle && !(title + ' ' + sub).toLowerCase().includes(needle)) continue
		if (skip > 0) {
			skip--
			continue
		}
		if (found.length === take) return { rows: found, more: true }
		found.push({
			key: 'p' + item.id,
			kind: 'project',
			title,
			sub,
			href: projectURL(item, settings),
			done: item.is_archived,
		})
	}
	return { rows: found, more: false }
}
export function shortcuts(lang: Lang): Hit[] {
	const zh = lang === 'zh-CN'
	return [
		{ kind: 'new', key: 'new', title: zh ? '新建任务' : 'New task' },
		{ kind: 'jump', key: 'project', href: '/projects/new', title: zh ? '新建项目' : 'New project' },
		{ kind: 'jump', key: 'team', href: '/teams/new', title: zh ? '新建团队' : 'New team' },
		{ kind: 'jump', key: 'agenda', href: '/calendar', title: zh ? '日历' : 'Calendar' },
		{ kind: 'jump', key: 'notes', href: '/notes', title: zh ? '笔记' : 'Notes' },
		{ kind: 'jump', key: 'wellness', href: '/wellness', title: zh ? '休养生息 · 饮食与喝水打卡' : 'Wellness · Meals and water' },
		{ kind: 'jump', key: 'ai', href: '/ai', title: zh ? '阿罗娜' : 'Arona' },
		{ kind: 'jump', key: 'history', href: '/projects/history', title: zh ? '项目时间线' : 'Project history' },
		{ kind: 'jump', key: 'settings', href: '/user/settings', title: zh ? '个人设置' : 'Settings' },
		{ kind: 'help', key: 'help', title: zh ? '使用指南' : 'Guides' },
	]
}
export type Results = { rows: Hit[]; more: boolean; missing?: 'project' | 'label' }
const pageSize = 14
const directId = /^#([1-9]\d*)$/
const ticketId = /^([A-Za-z0-9_]+)-([1-9]\d*)$/
export function directorySearch(search: ReturnType<typeof lookup>, page: number) {
	return (
		page === 1 &&
		search.scope === 'all' &&
		!!search.text &&
		!directId.test(search.text) &&
		!ticketId.test(search.text)
	)
}
function taskRows(items: Task[], projects: Project[]): Hit[] {
	return items.flatMap((task) => {
		if (!task.id || task.id < 0) return []
		const project = projects.find((p) => p.id === task.project_id)
		return [
			{
				key: 't' + task.id,
				kind: 'task',
				title: task.title || '#' + task.id,
				sub: [task.identifier || '#' + task.id, project?.title].filter(Boolean).join(' · '),
				href: '/tasks/' + task.id,
				done: task.done,
			},
		]
	})
}
export async function remote(
	session: Session,
	projects: Project[],
	search: ReturnType<typeof lookup>,
	page: number,
	signal: AbortSignal,
	label?: number,
	project?: number,
	take = pageSize,
): Promise<Results> {
	const { scope, text } = search
	const query = { q: text, page, per_page: take }
	const client = session.client
	const more = (total?: number) => !!total && page < total
	if (scope === 'labels') {
		const { data } = await labelsList({ client, signal, query })
		return {
			rows: (data.items ?? []).flatMap((item) =>
				item.id
					? [{ key: 'l' + item.id, kind: 'label', title: item.title || '#' + item.id, label: item.id }]
					: [],
			),
			more: more(data.total_pages),
		}
	}
	if (scope === 'teams') {
		const { data } = await teamsList({ client, signal, query: { ...query, include_public: false } })
		return {
			rows: (data.items ?? []).flatMap((item) =>
				item.id
					? [
							{
								key: 'g' + item.id,
								kind: 'team',
								title: item.name || '#' + item.id,
								href: '/teams/' + item.id + '/edit',
							},
						]
					: [],
			),
			more: more(data.total_pages),
		}
	}
	if (scope === 'projects') return { rows: [], more: false }
	const limits = search.limits
	let labels = label ? [label] : []
	if (limits) {
		if (limits.project) {
			project = projectID(projects, limits)
			if (!project) return { rows: [], more: false, missing: 'project' }
		}
		if (limits.labels.length) {
			// At most two concurrent reads and one exact directory page per
			// name. A partial set must not silently broaden the search.
			if (limits.labels.length > 8) return { rows: [], more: false, missing: 'label' }
			let i = 0
			const list: import('@sdk/types.gen').Label[] = []
			let truncated = false
			const worker = async () => {
				while (i < limits.labels.length) {
					const q = limits.labels[i++]
					const { data } = await labelsList({ client, signal, query: { q, page: 1, per_page: 50 } })
					signal.throwIfAborted()
					if ((data.total_pages ?? 1) > 1) truncated = true
					list.push(...(data.items ?? []))
				}
			}
			await Promise.all([worker(), worker()])
			const ids = labelIDs([...new Map(list.map((t) => [t.id, t])).values()], limits)
			if (!ids || truncated) return { rows: [], more: false, missing: 'label' }
			labels = ids
		}
	}
	const direct = directId.exec(text)
	const ticket = ticketId.exec(text)
	if (!project && !labels.length && page === 1 && (ticket || direct)) {
		try {
			const number = Number(ticket?.[2] ?? direct?.[1])
			if (!Number.isSafeInteger(number)) return { rows: [], more: false }
			const { data } = ticket
				? await tasksReadByIndex({ client, signal, path: { project: ticket[1], index: number } })
				: await tasksRead({ client, signal, path: { task: number } })
			return { rows: taskRows([data], projects), more: false }
		} catch (e) {
			if ((e as { status?: number })?.status !== 404 && (e as { status?: number })?.status !== 403) throw e
			if (direct) return { rows: [], more: false }
		}
	}
	const options = {
		client,
		signal,
		query: {
			...query,
			sort_by: text ? ['done', 'relevance'] : ['done'],
			filter: labels.length ? 'labels in ' + labels.join(', ') : undefined,
		},
	}
	const { data } = project
		? await projectTasksList({ ...options, path: { project } })
		: await tasksList(options)
	return { rows: taskRows(data.items ?? [], projects), more: more(data.total_pages) }
}
