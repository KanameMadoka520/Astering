import type { Label, Project, User, Task, TaskWritable } from '@sdk/types.gen'
import type { Row } from './parse'

export type Issue =
	| NonNullable<Row['issue']>
	| 'person'
	| 'label'
	| 'mixed'
	| 'permission'
	| 'project'
	| 'lookup'
	| 'changed'
	| 'count'
export class Ineligible extends Error {
	constructor(
		readonly reason: Issue,
		readonly value = '',
	) {
		super(reason)
	}
}
export interface Directory {
	projects: () => Promise<Project[]>
	people: (project: number, q: string) => Promise<User[]>
	labels: (q: string) => Promise<Label[]>
}
type Target = Project & { id: number }
export type Link = { type: 'person' | 'label'; id?: number; name: string }
export type Candidate = { row: Row; links: Link[] }
export type Ready = { target: Target; cross: boolean; rows: Candidate[] }
export type Action = { task: number; link: Link }
export type Receipt = { tasks: Task[]; missing: Action[] }
export type Options = { bucket_id?: number; start_date?: string; end_date?: string }

const key = (title?: string) => title?.trim().toLowerCase() ?? ''
const positive = (id?: number): id is number => Number.isSafeInteger(id) && id! > 0
const validTarget = (p: Project): p is Target =>
	positive(p.id) && !p.is_archived && (p.max_permission === 1 || p.max_permission === 2)
export function target(source: Project, requested: string | undefined, projects: Project[]): Target {
	if (!requested) {
		if (!validTarget(source)) throw new Ineligible('permission', source.title)
		return source
	}
	const q = key(requested)
	const matches = projects.filter((p) => key(p.title) === q || key(p.identifier) === q)
	if (matches.length !== 1) throw new Ineligible('project', requested)
	if (!validTarget(matches[0])) throw new Ineligible('permission', requested)
	return matches[0]
}
function person(users: User[], q: string): Link {
	const exact = users.filter((u) => [u.username, u.name, u.email].some((s) => key(s) === key(q)))
	const match = exact.length === 1 ? exact[0] : undefined
	if (!positive(match?.id) || !match.username) throw new Ineligible('person', q)
	return { type: 'person', id: match.id, name: match.username }
}
export function label(labels: Label[], q: string): Link {
	const exact = labels.filter((l) => key(l.title) === key(q))
	if (exact.length > 1 || (exact.length === 1 && !positive(exact[0].id))) throw new Ineligible('label', q)
	return { type: 'label', id: exact[0]?.id, name: exact[0]?.title ?? q }
}
function distinct(items: string[]) {
	return new Map(items.map((item) => [key(item), item]))
}
export async function plan(source: Project, rows: Row[], directory: Directory): Promise<Ready> {
	for (const row of rows) if (row.issue) throw new Ineligible(row.issue, row.source)
	const projects = rows.some((r) => r.project) ? await directory.projects() : []
	const targets = rows.map((r) => target(source, r.project, projects))
	const project = targets[0]
	if (!project || targets.some((p) => p.id !== project.id)) throw new Ineligible('mixed')
	const cross = source.id !== project.id
	const people = new Map<string, Link>(),
		labels = new Map<string, Link>()
	// Bound resolver concurrency and deduplicate text across a pasted batch.
	const queue = [
		...[...distinct(rows.flatMap((r) => r.people))].map(
			([k, q]) =>
				async () =>
					people.set(k, person(await directory.people(project.id, q), q)),
		),
		...[...distinct(rows.flatMap((r) => r.labels))].map(
			([k, q]) =>
				async () =>
					labels.set(k, label(await directory.labels(q), q)),
		),
	]
	let i = 0
	const worker = async () => {
		while (i < queue.length) await queue[i++]()
	}
	await Promise.all([worker(), worker()])
	return {
		target: project,
		cross,
		rows: rows.map((row) => {
			const links = new Set([
				...row.people.map((q) => people.get(key(q))!),
				...row.labels.map((q) => labels.get(key(q))!),
			])
			const unique = new Map([...links].map((link) => [link.type + ':' + (link.id ?? key(link.name)), link]))
			return { row, links: [...unique.values()] }
		}),
	}
}
export function request(ready: Ready, options: Options): TaskWritable[] {
	const fields = { ...options }
	if (ready.cross) delete fields.bucket_id
	return ready.rows.map(({ row }) => ({ ...fields, ...row.task }))
}
export function receipt(ready: Ready, tasks: Task[]): Receipt {
	const seen = new Set<number>()
	if (
		tasks.length !== ready.rows.length ||
		tasks.some((t, i) => {
			if (
				!positive(t.id) ||
				seen.has(t.id) ||
				t.project_id !== ready.target.id ||
				t.title !== ready.rows[i].row.task.title
			)
				return true
			seen.add(t.id)
			return false
		})
	)
		throw new TypeError('Unverified task receipt')
	return {
		tasks,
		missing: ready.rows.flatMap(({ links }, i) => links.map((link) => ({ task: tasks[i].id!, link }))),
	}
}
export interface Bindings {
	check: () => void
	read: (id: number) => Promise<Task>
	newLabel: (name: string) => Promise<number>
	apply: (task: number, type: Link['type'], id: number) => Promise<void>
}
/** A retry has no create-task function. Check the original server ID and
 * project before doing anything, including after a lost response. */
export async function apply(
	ready: Ready,
	previous: Receipt,
	retry: boolean,
	api: Bindings,
	progress: (count: number) => void,
): Promise<Receipt> {
	const missing: Action[] = []
	const current = new Map<number, Task | null>()
	if (!retry) for (const task of previous.tasks) current.set(task.id!, task)
	const failed = new Set<string>()
	let done = 0
	for (const action of previous.missing) {
		const { task, link } = action
		api.check()
		try {
			if (!current.has(task)) {
				current.set(task, null)
				const value = await api.read(task)
				if (value.id === task && value.project_id === ready.target.id) current.set(task, value)
			}
			const value = current.get(task)
			if (!value) throw new Ineligible('changed')
			if (!link.id && link.type === 'label') {
				if (failed.has(link.name)) throw new Ineligible('label', link.name)
				failed.add(link.name)
				link.id = await api.newLabel(link.name)
			}
			if (!positive(link.id)) throw new Ineligible('changed')
			const linked = link.type === 'label' ? value.labels : value.assignees
			if (!linked?.some((u) => u.id === link.id)) await api.apply(task, link.type, link.id)
		} catch {
			api.check()
			missing.push(action)
		}
		progress(++done)
	}
	return { tasks: previous.tasks, missing }
}
