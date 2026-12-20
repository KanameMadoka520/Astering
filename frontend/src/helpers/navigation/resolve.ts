import type {RouteLocationRaw} from 'vue-router'

import type {ProjectResponse} from '@/client/queries/projects'
import {datedRoute, sections, simpleRoute, viewKinds} from './destinations'
import {spokenNumber} from './dates'
import {searchKey, type Destination, type Target} from './parse'

type Resource = {
	id: number
	title: string
	aliases?: string[]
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
	projects: () => Promise<NavigationProject[]>
	views: (projectId: number) => Promise<ProjectResponse['views']>
	spaces: () => Promise<Resource[]>
	documents: (page: 'task' | 'note', text: string, id?: number, projectId?: number) => Promise<Documents>
}

export type Choice = {
	page: Destination
	label?: string
	detail?: string
} & (
	| {route: RouteLocationRaw}
	| {target: Target, projectId?: number}
)

export type Resolution = {
	choices: Choice[]
	narrowProject?: Target
	prompt?: 'choose' | 'project' | 'space' | 'view' | 'noView' | 'noMatch' | 'more' | 'noSpace' | 'needName'
}

function matchResources<T extends Resource>(options: T[], name: string) {
	const needle = searchKey(name)
	const exact: T[] = []
	const partial: T[] = []
	if (!needle) return {matches: exact, exact: false}
	for (const item of options) {
		const aliases = [item.title, ...(item.aliases ?? [])].map(searchKey)
		if (aliases.includes(needle)) exact.push(item)
		else if (aliases.some(alias => alias.includes(needle))) partial.push(item)
	}
	return {
		matches: exact.length ? exact : partial,
		exact: exact.length > 0,
	}
}

function results(choices: Choice[], prompt?: Resolution['prompt']): Resolution {
	if (choices.length === 0) return {choices, prompt: prompt === 'needName' ? prompt : 'noMatch'}
	if (choices.length > 12) return {choices: choices.slice(0, 12), prompt: 'more'}
	return {
		choices,
		...(prompt || choices.length > 1 ? {prompt: prompt ?? 'choose'} : {}),
	}
}

function resourceChoice(page: Destination, item: Resource) {
	return {
		page,
		label: item.title,
		detail: [item.detail, '#' + item.id].filter(Boolean).join(' · '),
	}
}

function direct(page: Destination, route: RouteLocationRaw): Resolution {
	return {choices: [{page, route}]}
}

function matchesId(name: string) {
	const found = /^(?:#|编号|id)\s*([零〇一二两三四五六七八九十\d]+)$/iu.exec(name)
	const value = spokenNumber(found?.[1] ?? '')
	return Number.isSafeInteger(value) && value > 0 ? value : undefined
}

async function documentResolution(page: 'task' | 'note', name: string, library: Library, projectId?: number) {
	if (!name) return results([], 'needName')
	const id = matchesId(name)
	const {items, more} = await library.documents(page, name, id, projectId)
	const found = id
		? {matches: items.filter(item => item.id === id), exact: true}
		: matchResources(items, name)
	const choices = found.matches.map(item => ({
		...resourceChoice(page, item),
		route: page === 'note'
			? {name: 'notes.detail', params: {noteId: item.id}}
			: {name: 'task.detail', params: {id: item.id}},
	}))
	return results(choices, more ? 'more' : found.exact ? undefined : 'choose')
}

async function spaceResolution(target: Target, library: Library): Promise<Resolution> {
	const {page, subject} = target
	if (page === 'compass' && !subject) return direct(page, {name: 'compass.index'})
	const spaces = await library.spaces()
	if (!spaces.length) return {
		prompt: 'noSpace',
		choices: [{page: 'compass', route: {name: 'compass.index'}}],
	}
	const selected = spaces.find(space => space.id === library.currentSpace)
	const {matches, exact} = subject
		? matchResources(spaces, subject)
		: {matches: selected ? [selected] : spaces, exact: true}
	const kind = sections[page as keyof typeof sections]
	const choices = matches.map(space => ({
		...resourceChoice(page, space),
		route: {
			name: 'compass.space',
			params: {spaceId: space.id},
			...(kind ? {query: {kind}, hash: '#compass-library'} : {}),
		},
	}))
	return results(choices, !exact || choices.length > 1 ? 'space' : undefined)
}

async function projectRoute(target: Target, project: NavigationProject, library: Library): Promise<Resolution> {
	const {page} = target
	const projectId = project.id
	if (page === 'task') return documentResolution(page, target.subject ?? '', library, projectId)
	if (page === 'calendar' || page === 'timeline' || page === 'lifecycle') {
		return direct(page, datedRoute(target, projectId))
	}
	if (page === 'versions') return direct(page, {name: 'project.versions', params: {projectId}})
	const overview = {name: 'project.index', params: {projectId}}
	if (page === 'project') return direct(page, overview)

	const views = project.views.length ? project.views : await library.views(projectId)
	const kind = viewKinds[page as keyof typeof viewKinds]
	const candidates = views.filter(view => view.view_kind === kind && (view.id ?? 0) > 0)
	if (!candidates.length) return {
		prompt: 'noView',
		choices: [{
			...resourceChoice('project', project),
			route: overview,
		}],
	}
	return results(candidates.map(view => ({
		page,
		label: view.title,
		detail: project.title + ' · #' + view.id,
		route: {
			name: 'project.view',
			params: {projectId, viewId: view.id},
		},
	})), candidates.length > 1 ? 'view' : undefined)
}

async function projectResolution(target: Target, library: Library, chosen?: number): Promise<Resolution> {
	const projects = await library.projects()
	const {page} = target
	const subject = page === 'task' ? target.inProject : target.subject
	const selected = chosen ?? (subject ? undefined : library.currentProject)
	if (selected) {
		const project = projects.find(item => item.id === selected)
		if (project) return projectRoute(target, project, library)
		if (chosen || target.current) return results([])
	}
	const id = subject && matchesId(subject)
	const {matches, exact} = subject && !id
		? matchResources(projects, subject)
		: {
			matches: id ? projects.filter(item => item.id === id) : [...projects].sort((a, b) =>
				Number(b.is_favorite) - Number(a.is_favorite)),
			exact: !target.current,
		}
	if (matches.length === 1 && exact) return projectRoute(target, matches[0], library)
	const result = results(matches.map(item => ({
		...resourceChoice(page, item),
		target,
		projectId: item.id,
	})), 'project')
	return {...result, narrowProject: target}
}

export function refineProject(original: Target, name: string): Target {
	const {current: _current, ...target} = original
	return target.page === 'task' ? {...target, inProject: name} : {...target, subject: name}
}

export async function resolveTarget(target: Target, library: Library, projectId?: number): Promise<Resolution> {
	const {page, subject} = target
	const route = simpleRoute(page)
	if (route) return direct(page, route)
	if (page === 'task' && (target.inProject || target.current)) return projectResolution(target, library, projectId)
	if (page === 'task' || page === 'note') return documentResolution(page, subject ?? '', library)
	if (page === 'compass' || Object.hasOwn(sections, page)) return spaceResolution(target, library)
	if (!subject && !target.current && (page === 'calendar' || page === 'timeline' || page === 'lifecycle')) {
		return direct(page, datedRoute(target))
	}
	if (page === 'project' || page === 'versions' || Object.hasOwn(viewKinds, page) ||
		page === 'calendar' || page === 'timeline' || page === 'lifecycle') {
		return projectResolution(target, library, projectId)
	}
	return results([])
}
