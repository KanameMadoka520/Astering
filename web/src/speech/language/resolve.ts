// Ported from Astering .81 frontend/src/helpers/navigation/resolve.ts.
import type { RouteLocationRaw } from './wire'

import type { ProjectResponse } from './wire'
import { datedRoute, sections, simpleRoute, viewKinds } from './destinations'
import { spokenNumber } from './dates'
import { searchKey, type Destination, type DestinationFocus, type Target } from './parse'
import type { ColumnCommand } from './pageCommands'
import { homophones, phoneticKey, repetitionRepairs } from './phonetics'
import type { NoteLookup } from './noteLookup'

type Resource = {
	id: number
	title: string
	aliases?: string[]
	segmentId?: number
	detail?: string
}

export type NavigationProject = Resource & Pick<ProjectResponse, 'views' | 'is_favorite'>

type Documents = {
	items: Resource[]
	more: boolean
}

export type Library = {
	currentProject?: number
	currentSpace?: number
	projects: (fresh?: boolean) => Promise<NavigationProject[]>
	views: (projectId: number) => Promise<ProjectResponse['views']>
	canOpenSettings?: (projectId: number, page: 'projectSharing' | 'projectBackground') => Promise<boolean>
	spaces: () => Promise<Resource[]>
	documents: (page: 'task' | 'note', text: string, id?: number, projectId?: number) => Promise<Documents>
	recentDocuments?: (page: 'task' | 'note', projectId?: number, signal?: AbortSignal) => Promise<Resource[]>
	notes?: (lookup: NoteLookup) => Promise<Documents>
	files?: (name: string, id?: number) => Promise<Documents>
	canReadProjectFiles?: (projectId: number) => Promise<boolean>
}

export type Choice = {
	page: Destination
	label?: string
	detail?: string
	focus?: DestinationFocus
} & ({ route: RouteLocationRaw } | { target: Target; projectId?: number } | { column: number })

export type Resolution = {
	choices: Choice[]
	narrowProject?: Target
	unreviewedTask?: boolean
	narrowDocument?: {
		page: 'note' | 'task'
		projectId?: number
		lookup?: NoteLookup
		focus?: DestinationFocus
	}
	prompt?:
		| 'choose'
		| 'confirmChoice'
		| 'project'
		| 'space'
		| 'view'
		| 'noView'
		| 'noMatch'
		| 'more'
		| 'noSpace'
		| 'needName'
		| 'noAccess'
}

// A single missing, inserted or different letter can be a dictation error.
// Only offer it as a choice. Avoid conflating room numbers and class names.
function nearbyTitle(a: string, b: string) {
	if (
		Math.abs(a.length - b.length) > 1 ||
		Math.min(a.length, b.length) < 4 ||
		Math.max(a.length, b.length) > 100 ||
		/[\p{N}零〇一二两三四五六七八九十]/u.test(a + b)
	)
		return false
	const x = [...a]
	const y = [...b]
	if (Math.abs(x.length - y.length) > 1 || Math.min(x.length, y.length) < 4) return false
	let i = 0
	while (i < x.length && x[i] === y[i]) i++
	// At the first difference skip one code point on the longer side, or
	// one on both sides for a substitution. The entire suffix must match.
	const left = x.length < y.length ? i : i + 1
	const right = y.length < x.length ? i : i + 1
	return x.slice(left).join('') === y.slice(right).join('')
}

function matchResources<T extends Resource>(options: T[], name: string, allowNearby = false) {
	const needle = searchKey(name)
	const exact: T[] = []
	const partial: T[] = []
	const suggestions: T[] = []
	if (!needle) return { matches: exact, exact: false }
	const repaired = repetitionRepairs(needle)
	for (const item of options) {
		const aliases = [item.title, ...(item.aliases ?? [])].map(searchKey)
		if (aliases.includes(needle)) exact.push(item)
		else if (aliases.some((alias) => alias.includes(needle))) partial.push(item)
		else if (
			repaired.has(aliases[0]) ||
			(allowNearby && !exact.length && !partial.length && nearbyTitle(needle, aliases[0]))
		)
			suggestions.push(item)
	}
	return {
		matches: exact.length ? exact : partial.length ? partial : suggestions,
		exact: exact.length > 0,
	}
}

async function checkSpokenTitle<T extends Resource>(
	found: { matches: T[]; exact: boolean },
	observed: T[],
	name: string,
	recent?: (signal: AbortSignal) => Promise<T[]>,
) {
	const title = found.matches[0]
	if (
		!title ||
		!found.exact ||
		found.matches.length !== 1 ||
		!phoneticKey(name) ||
		searchKey(title.title) !== searchKey(name)
	)
		return found

	const peers = (items: T[]) =>
		homophones(
			items.filter((item) => item.id !== title.id),
			name,
			true,
		)
	const controller = new AbortController()
	let timer: ReturnType<typeof setTimeout> | undefined
	try {
		const known = await peers(observed)
		if (known.length) return { matches: [title, ...known], exact: false }
		if (!recent) return found
		timer = setTimeout(
			() => controller.abort(new DOMException('Title lookup timed out', 'TimeoutError')),
			1500,
		)
		const items = await recent(controller.signal)
		controller.signal.throwIfAborted()
		clearTimeout(timer)
		const similar = await peers(items)
		return similar.length ? { matches: [title, ...similar], exact: false } : found
	} catch (error) {
		if (
			(error instanceof DOMException && error.name === 'AbortError' && !controller.signal.aborted) ||
			(error &&
				typeof error === 'object' &&
				'status' in error &&
				[401, 403, 404].some((code) => code === error.status))
		)
			throw error
		return { matches: [title], exact: false }
	} finally {
		clearTimeout(timer)
	}
}

async function findResource<T extends Resource>(options: T[], subject: string, unreviewedSpeech = false) {
	const id = matchesId(subject)
	if (id) return { matches: options.filter((item) => item.id === id), exact: true }
	const named = matchResources(options, subject)
	if (named.matches.length) return unreviewedSpeech ? checkSpokenTitle(named, options, subject) : named
	const similar = await homophones(options, subject)
	if (similar.length) return { matches: similar, exact: false }
	return matchResources(options, subject, true)
}

function results(choices: Choice[], prompt?: Resolution['prompt']): Resolution {
	if (choices.length === 0) return { choices, prompt: prompt === 'needName' ? prompt : 'noMatch' }
	if (choices.length > 12) return { choices: choices.slice(0, 12), prompt: 'more' }
	return {
		choices,
		...(prompt || choices.length > 1 ? { prompt: prompt ?? 'choose' } : {}),
	}
}

function resourceChoice(page: Destination, item: Resource) {
	return {
		page,
		label: item.title,
		detail: [item.detail, '#' + item.id].filter(Boolean).join(' · '),
	}
}

export function resolveColumn(command: ColumnCommand, columns: Resource[], activeId?: number): Resolution {
	const at = (item: Resource): Choice => ({ ...resourceChoice('board', item), column: item.id })
	if ('name' in command) {
		const { matches, exact } = matchResources(columns, command.name)
		return results(matches.map(at), exact ? undefined : 'choose')
	}
	const current = columns.findIndex((item) => item.id === activeId)
	const index =
		'index' in command
			? command.index
			: command.move === 'last'
				? columns.length - 1
				: current < 0
					? -1
					: current + (command.move === 'next' ? 1 : -1)
	return results(columns[index] ? [at(columns[index])] : [])
}

function direct(page: Destination, route: RouteLocationRaw): Resolution {
	return { choices: [{ page, route }] }
}

function matchesId(name: string) {
	const found = /^(?:#|编号|id)\s*([零〇一二两三四五六七八九十\d]+)$/iu.exec(name)
	const value = spokenNumber(found?.[1] ?? '')
	return Number.isSafeInteger(value) && value > 0 ? value : undefined
}

async function documentResolution(
	page: 'task' | 'note',
	name: string,
	library: Library,
	projectId?: number,
	unreviewedSpeech = false,
): Promise<Resolution> {
	const narrowDocument = { page, projectId }
	if (!name) return { ...results([], 'needName'), narrowDocument }
	const id = matchesId(name)
	const { items, more } = await library.documents(page, name, id, projectId)
	let found = id
		? { matches: items.filter((item) => item.id === id), exact: true }
		: matchResources(items, name)
	if (unreviewedSpeech && !id && found.exact && !more) {
		const recent = library.recentDocuments
		found = await checkSpokenTitle(
			found,
			items,
			name,
			recent && ((signal) => recent(page, projectId, signal)),
		)
	}
	// Server search doesn't match homophones. Sample one recent page, never
	// the entire library, and never retry in a less restricted project.
	if (!id && !found.matches.length && phoneticKey(name) && library.recentDocuments) {
		const recent = await library.recentDocuments(page, projectId)
		const candidates = await findResource(recent, name)
		found = { matches: candidates.matches, exact: false }
	}
	const choices = found.matches.map((item) => ({
		...resourceChoice(page, item),
		route:
			page === 'note'
				? { name: 'notes.detail', params: { noteId: item.id } }
				: { name: 'task.detail', params: { id: item.id } },
	}))
	const result = results(choices, more ? 'more' : found.exact ? undefined : 'choose')
	return result.prompt ? { ...result, narrowDocument } : result
}

async function spaceResolution(
	target: Target,
	library: Library,
	unreviewedSpeech: boolean,
): Promise<Resolution> {
	const { page, subject } = target
	if (page === 'compass' && !subject) return direct(page, { name: 'compass.index' })
	const spaces = await library.spaces()
	if (!spaces.length)
		return {
			prompt: 'noSpace',
			choices: [{ page: 'compass', route: { name: 'compass.index' } }],
		}
	const selected = spaces.find((space) => space.id === library.currentSpace)
	const { matches, exact } = subject
		? await findResource(spaces, subject, unreviewedSpeech)
		: { matches: selected ? [selected] : spaces, exact: true }
	const kind = sections[page as keyof typeof sections]
	const choices = matches.map((space) => ({
		...resourceChoice(page, space),
		route: {
			name: 'compass.space',
			params: { spaceId: space.id },
			...(kind ? { query: { kind }, hash: '#compass-library' } : {}),
		},
	}))
	return results(choices, !exact || choices.length > 1 ? 'space' : undefined)
}

async function projectRoute(
	target: Target,
	project: NavigationProject,
	library: Library,
	unreviewedTask: boolean,
): Promise<Resolution> {
	const { page } = target
	const projectId = project.id
	if (page === 'task')
		return documentResolution(page, target.subject ?? '', library, projectId, unreviewedTask)
	if (page === 'calendar' || page === 'timeline' || page === 'lifecycle') {
		return direct(page, datedRoute(target, projectId))
	}
	if (page === 'driveProject') {
		if (!(await library.canReadProjectFiles?.(projectId))) return { choices: [], prompt: 'noAccess' }
		return direct(page, {
			name: 'drive',
			query: {
				view: 'team',
				project: String(projectId),
				...(target.fileType ? { type: target.fileType } : {}),
			},
		})
	}
	if (page === 'versions') return direct(page, { name: 'project.versions', params: { projectId } })
	if (page === 'projectSharing' || page === 'projectBackground') {
		if (!(await library.canOpenSettings?.(projectId, page))) return { choices: [], prompt: 'noAccess' }
		return direct(page, {
			name: page === 'projectSharing' ? 'project.settings.share' : 'project.settings.background',
			params: { projectId },
		})
	}
	const overview = { name: 'project.index', params: { projectId } }
	if (page === 'project') return direct(page, overview)

	const views = project.views.length ? project.views : await library.views(projectId)
	const kind = viewKinds[page as keyof typeof viewKinds]
	const candidates = views.filter((view) => view.view_kind === kind && (view.id ?? 0) > 0)
	if (!candidates.length)
		return {
			prompt: 'noView',
			choices: [
				{
					...resourceChoice('project', project),
					route: overview,
				},
			],
		}
	return results(
		candidates.map((view) => ({
			page,
			label: view.title,
			detail: project.title + ' · #' + view.id,
			route: {
				name: 'project.view',
				params: { projectId, viewId: view.id },
			},
		})),
		candidates.length > 1 ? 'view' : undefined,
	)
}

async function projectResolution(
	target: Target,
	library: Library,
	chosen: number | undefined,
	unreviewedSpeech: boolean,
	unreviewedTask: boolean,
): Promise<Resolution> {
	const { page } = target
	const projects = await library.projects(page === 'driveProject')
	const subject = page === 'task' ? target.inProject : target.subject
	const selected = chosen ?? (subject ? undefined : library.currentProject)
	if (selected) {
		const project = projects.find((item) => item.id === selected)
		if (project) return projectRoute(target, project, library, unreviewedTask)
		if (chosen || target.current) return results([])
	}
	const { matches, exact } = subject
		? await findResource(projects, subject, unreviewedSpeech)
		: {
				matches: [...projects].sort((a, b) => Number(b.is_favorite) - Number(a.is_favorite)),
				exact: !target.current,
			}
	if (matches.length === 1 && exact) return projectRoute(target, matches[0], library, unreviewedTask)
	const result = results(
		matches.map((item) => ({
			...resourceChoice(page, item),
			target,
			projectId: item.id,
		})),
		'project',
	)
	return { ...result, narrowProject: target, ...(page === 'task' ? { unreviewedTask } : {}) }
}

export function refineProject(original: Target, name: string): Target {
	const { current: _current, ...target } = original
	return target.page === 'task' ? { ...target, inProject: name } : { ...target, subject: name }
}

// Consider page names only when the speaker did not explicitly specify
// a resource type or scope. A real accessible project wins, and a sound
// match always needs the user's confirmation before it can open anything.
const spokenPages: { title: string; page: Destination }[] = [
	{ title: '网盘', page: 'drive' },
	{ title: '回收站', page: 'driveTrash' },
	{ title: '笔记', page: 'notes' },
	{ title: '星图', page: 'compass' },
	{ title: '日历', page: 'calendar' },
	{ title: '工作台', page: 'home' },
	{ title: '阿罗娜', page: 'arona' },
	{ title: '设置', page: 'settings' },
	{ title: '看板', page: 'board' },
	{ title: '甘特图', page: 'gantt' },
	{ title: '行动纲领', page: 'action' },
	{ title: '语音识别', page: 'speech' },
]

export async function resolveUnqualified(
	name: string,
	library: Library,
	unreviewedSpeech = false,
): Promise<Resolution> {
	const project = await resolveTarget(
		{ page: 'project', subject: name },
		library,
		undefined,
		unreviewedSpeech,
	)
	if (project.choices.length || project.prompt !== 'noMatch') return project
	const similar = await homophones(spokenPages, name)
	if (!similar.length) return project
	return results(
		similar.map(({ page }) => ({ page, target: { page } })),
		'choose',
	)
}

export async function resolveTarget(
	target: Target,
	library: Library,
	projectId?: number,
	unreviewedSpeech = false,
	unreviewedTask = unreviewedSpeech,
): Promise<Resolution> {
	const result = await resolvePage(target, library, projectId, unreviewedSpeech, unreviewedTask)
	const { focus } = target
	if (!focus) return result
	if (result.narrowDocument) result.narrowDocument.focus = focus
	// A fallback project overview, e.g. when a project has no board, must
	// never acquire the child of a different resource.
	for (const item of result.choices) {
		if (focus.kind === 'noteSection' && focus.section === 'transcript' && item.focus?.kind === 'noteSection')
			continue
		if ('route' in item && item.page === (focus.kind === 'column' ? 'board' : 'note')) item.focus = focus
	}
	return result
}

async function resolvePage(
	target: Target,
	library: Library,
	projectId: number | undefined,
	unreviewedSpeech: boolean,
	unreviewedTask: boolean,
): Promise<Resolution> {
	const { page, subject } = target
	if (page === 'notes' && target.lookup) {
		if (!library.notes) return results([])
		const { items, more } = await library.notes(target.lookup)
		const recording = target.lookup.filter === 'recorded' || target.lookup.filter === 'latest_recording'
		const latest = target.lookup.filter === 'latest' || target.lookup.filter === 'latest_recording'
		const choices: Choice[] = (latest ? items.slice(0, 1) : items).map((item) => ({
			...resourceChoice('note', item),
			...(recording
				? {
						focus: {
							kind: 'noteSection' as const,
							section: 'transcript' as const,
							segmentId: item.segmentId,
						},
					}
				: {}),
			route: { name: 'notes.detail', params: { noteId: item.id } },
		}))
		const result = results(choices, !latest && more ? 'more' : undefined)
		if (result.prompt) result.narrowDocument = { page: 'note', lookup: target.lookup }
		return result
	}
	const route = simpleRoute(page, target.fileType)
	if (route) return direct(page, route)
	if (page === 'driveFile') {
		if (!subject || !library.files) return results([])
		const id = matchesId(subject)
		// A malformed ID must not widen to filename search.
		if (!id && /^(?:#|编号|id\s*\d)/iu.test(subject)) return results([])
		const { items, more } = await library.files(subject, id)
		const normalized = (name: string) => name.trim().normalize('NFKC').toLowerCase()
		const exact = id
			? items.filter((item) => item.id === id)
			: items.filter((item) => normalized(item.title) === normalized(subject))
		let found = { matches: exact, exact: exact.length > 0 }
		if (!id && unreviewedSpeech && found.exact) found = await checkSpokenTitle(found, items, subject)
		if (!id && !found.matches.length) {
			const similar = await findResource(items, subject, unreviewedSpeech)
			found = { matches: similar.matches, exact: false }
		}
		const choices: Choice[] = found.matches.map((item) => ({
			...resourceChoice(page, item),
			route: { name: 'drive', query: { file: String(item.id) } },
		}))
		return results(choices, more ? 'more' : found.exact ? undefined : 'choose')
	}
	if (page === 'driveProject') {
		if (target.current && projectId === undefined && !library.currentProject) return results([])
		if (!subject && !target.current) return results([], 'needName')
		return projectResolution(target, library, projectId, unreviewedSpeech, unreviewedTask)
	}
	if (page === 'task' && (target.inProject || target.current))
		return projectResolution(target, library, projectId, unreviewedSpeech, unreviewedTask)
	if (page === 'task' || page === 'note')
		return documentResolution(page, subject ?? '', library, undefined, unreviewedSpeech)
	if (page === 'compass' || Object.hasOwn(sections, page))
		return spaceResolution(target, library, unreviewedSpeech)
	if (!subject && !target.current && (page === 'calendar' || page === 'timeline' || page === 'lifecycle')) {
		return direct(page, datedRoute(target))
	}
	if (
		page === 'project' ||
		page === 'versions' ||
		page === 'projectSharing' ||
		page === 'projectBackground' ||
		Object.hasOwn(viewKinds, page) ||
		page === 'calendar' ||
		page === 'timeline' ||
		page === 'lifecycle'
	) {
		return projectResolution(target, library, projectId, unreviewedSpeech, unreviewedTask)
	}
	return results([])
}
