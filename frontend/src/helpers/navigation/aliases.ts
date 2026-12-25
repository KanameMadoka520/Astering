import type {RouteLocationNormalizedLoaded} from 'vue-router'
import type {VoiceAlias} from '@/client/queries/navigation'
import {isDestination, sections} from './destinations'
import {parseCommand, type Destination, type Target} from './parse'
import type {Surface} from './controls'

type Bookmark = {page: Destination, resource_id?: number}
export type SpokenAlias = Bookmark & {phrase: string}

export const places = [
	'home', 'today', 'upcoming', 'overdue', 'open', 'calendar', 'projects', 'notes',
	'drive', 'drivePinned', 'driveTrash', 'arona', 'aronaPreferences', 'automations', 'compass',
	'timeline', 'lifecycle', 'labels', 'teams', 'settings', 'models', 'speech', 'roles', 'mcp',
	'storage', 'sessions', 'push', 'showcase', 'profile', 'email',
] as const satisfies readonly Destination[]

function textKey(phrase: string) {
	return phrase.normalize('NFKC').toLowerCase().replace(/\s+/gu, '')
}

export function samePhrase(a: string, b: string) {
	return textKey(a) === textKey(b)
}

function validSpelling(value: unknown): value is string {
	if (typeof value !== 'string') return false
	const phrase = value.normalize('NFKC').trim()
	return /^[\p{L}\p{Nd} ]{2,48}$/u.test(phrase) && [...textKey(phrase)].length >= 2
}

export function validPhrase(value: string) {
	if (!validSpelling(value)) return false
	const phrase = value.normalize('NFKC').trim()
	// Reserved responses and negative or write commands always take priority.
	const command = parseCommand(phrase, '2000-01-01')
	return command.kind === 'match' || command.kind === 'open'
}

export function safeAlias(item: VoiceAlias): item is SpokenAlias {
	// Keep older names that are now reserved editable, but never execute them.
	if (!isDestination(item.page) || !validSpelling(item.phrase)) return false
	if (!item.resource_id) return item.resource_id === undefined && places.some(page => page === item.page)
	return Number.isSafeInteger(item.resource_id) && item.resource_id > 0 &&
		(['project', 'list', 'board', 'table', 'gantt', 'versions', 'projectSharing', 'projectBackground',
			'note', 'task', 'compass'].includes(item.page) || Object.hasOwn(sections, item.page))
}

function spokenForms(input: string) {
	const plain = input.normalize('NFKC').trim().replace(/[。！？!?.,，]+$/u, '').trim()
	const stripped = plain.replace(/^(?:(?:阿罗娜|阿萝娜|请|麻烦|我想|帮我|带我|给我|去|看看|打开|进入|翻到|切到)[,，\s]*|(?:please|open|go to|show(?: me)?|take me to)\s+)+/iu, '')
		.replace(/(?:吧|一下|呀|哦|\s+please)$/iu, '')
	return [textKey(plain), textKey(stripped)].filter(Boolean)
}

// Match an entire name or a polite request for it. Never match a substring
// of an unrelated command, or interpret the phrase as a URL.
export function aliasTarget(items: SpokenAlias[], input: string): Target | undefined {
	for (const form of spokenForms(input)) {
		const match = items.find(item => textKey(item.phrase) === form)
		if (match && validPhrase(match.phrase)) return {
			page: match.page,
			...(match.resource_id ? {subject: '#' + match.resource_id} : {}),
		}
	}
}

// An interim partial name must not trigger speculative model interpretation.
export function mightBeAlias(items: SpokenAlias[], input: string) {
	return spokenForms(input).some(form => items.some(item => textKey(item.phrase).startsWith(form)))
}

function bookmark(page: Destination, param: unknown): Bookmark | undefined {
	const id = typeof param === 'string' ? Number(param) : 0
	if (Number.isSafeInteger(id) && id > 0) return {page, resource_id: id}
}

// Only map sanctioned resources from the current route. No arbitrary route,
// private title, search text, calendar date or other query data is saved.
export function currentBookmark(
	route: Pick<RouteLocationNormalizedLoaded, 'name' | 'params' | 'query'>,
	surface?: Surface | 'list' | 'gantt',
): Bookmark | undefined {
	const {params, query} = route
	switch (route.name) {
		case 'project.view':
			return bookmark(surface === 'board' || surface === 'table' || surface === 'list' || surface === 'gantt'
				? surface : 'project', params.projectId)
		case 'project.index': return bookmark('project', params.projectId)
		case 'project.versions': return bookmark('versions', params.projectId)
		case 'project.settings.share': return bookmark('projectSharing', params.projectId)
		case 'project.settings.background': return bookmark('projectBackground', params.projectId)
		case 'task.detail': return bookmark('task', params.id)
		case 'notes.detail': return bookmark('note', params.noteId)
		case 'compass.space': {
			const kind = Object.entries(sections).find(([, kind]) => kind === query.kind)?.[0]
			return bookmark(isDestination(kind) ? kind : 'compass', params.spaceId)
		}
	}
}
