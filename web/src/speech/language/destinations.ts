// Ported from Astering .81 frontend/src/helpers/navigation/destinations.ts.
import type { RouteLocationRaw } from './wire'

import type { NavigationResult } from './wire'
import { calendarSelection, periodDate } from './dates'
import { noteLookup } from './noteLookup'
import type { Destination, DestinationFocus, Target } from './parse'

// This is the entire address space a speech command or model can reach.
// Query text, paths, URLs and IDs from a model never enter the router.
const aiSettings = (tab: 'chat' | 'transcription' | 'roles' | 'mcp') => ({
	name: 'user.settings.ai',
	query: { tab },
})

const wellness = (tab?: 'sleep' | 'trends' | 'reviews' | 'circle' | 'settings') => ({
	name: 'wellness',
	...(tab ? { query: { tab } } : {}),
})

const simple = {
	home: { name: 'home' },
	open: { name: 'home', query: { view: 'current' } },
	today: { name: 'home', query: { view: 'today' } },
	overdue: { name: 'home', query: { view: 'overdue' } },
	upcoming: { name: 'tasks.range' },
	projects: { name: 'projects.index' },
	notes: { name: 'notes' },
	notesShared: { name: 'notes', query: { scope: 'shared' } },
	notesIncoming: { name: 'notes', query: { scope: 'incoming' } },
	wellness: wellness(),
	wellnessSleep: wellness('sleep'),
	wellnessTrends: wellness('trends'),
	wellnessReviews: wellness('reviews'),
	wellnessCircle: wellness('circle'),
	wellnessSettings: wellness('settings'),
	timeTracking: { name: 'time.tracking' },
	notifications: { name: 'notifications' },
	feeds: { name: 'user.settings.feeds' },
	caldav: { name: 'user.settings.caldav' },
	totp: { name: 'user.settings.totp' },
	drive: { name: 'drive' },
	driveTrash: { name: 'drive', query: { view: 'trash' } },
	driveTeam: { name: 'drive', query: { view: 'team' } },
	driveTemporary: { name: 'drive', query: { view: 'temporary' } },
	driveOrphan: { name: 'drive', query: { view: 'orphan' } },
	drivePinned: { name: 'drive', query: { show: 'pinned' } },
	arona: { name: 'tcy-ai' },
	aronaPreferences: {
		name: 'tcy-ai',
		query: { panel: 'preferences' },
	},
	automations: { name: 'automations' },
	labels: { name: 'labels.index' },
	teams: { name: 'teams.index' },
	settings: { name: 'user.settings.general' },
	storage: { name: 'user.settings.storage' },
	sessions: { name: 'user.settings.sessions' },
	push: { name: 'user.settings.push' },
	showcase: { name: 'user.settings.showcase' },
	profile: { name: 'user.settings.avatar' },
	email: { name: 'user.settings.email-update' },
	models: aiSettings('chat'),
	speech: aiSettings('transcription'),
	roles: aiSettings('roles'),
	mcp: aiSettings('mcp'),
} satisfies Partial<Record<Destination, RouteLocationRaw>>

export const viewKinds = {
	board: 'kanban',
	table: 'table',
	list: 'list',
	gantt: 'gantt',
} as const

export const sections = {
	principle: 'principle',
	action: 'action',
	vision: 'vision',
	memory: 'memory',
	journal: 'note',
} as const

const dynamic: Record<
	Exclude<Destination, keyof typeof simple | keyof typeof sections | keyof typeof viewKinds>,
	true
> = {
	calendar: true,
	timeline: true,
	lifecycle: true,
	compass: true,
	project: true,
	driveProject: true,
	driveFile: true,
	versions: true,
	projectSharing: true,
	projectBackground: true,
	task: true,
	note: true,
}

export function isDestination(value: unknown): value is Destination {
	return (
		typeof value === 'string' &&
		(Object.hasOwn(simple, value) ||
			Object.hasOwn(viewKinds, value) ||
			Object.hasOwn(sections, value) ||
			Object.hasOwn(dynamic, value))
	)
}

const driveCollections = new Set<Destination>([
	'drive',
	'driveTrash',
	'driveTeam',
	'driveTemporary',
	'driveOrphan',
	'drivePinned',
	'driveProject',
])
const fileTypes = new Set<NonNullable<Target['fileType']>>([
	'image',
	'video',
	'audio',
	'document',
	'archive',
	'other',
])

export function simpleRoute(page: Destination, type?: Target['fileType']): RouteLocationRaw | undefined {
	if (!Object.hasOwn(simple, page)) return
	const route: RouteLocationRaw = simple[page as keyof typeof simple]
	return type && driveCollections.has(page) && fileTypes.has(type)
		? { ...route, query: { ...route.query, type } }
		: route
}

export function datedRoute(target: Target, projectId?: number): RouteLocationRaw {
	const project = projectId ? { project: String(projectId) } : {}
	if (target.page === 'calendar') {
		return {
			name: 'calendar',
			query: {
				...project,
				...(target.date ? { date: target.date } : {}),
				...(target.at ? { at: target.at } : {}),
				...(target.view ? { view: target.view } : {}),
			},
		}
	}
	return {
		name: 'projects.history',
		query: {
			...project,
			tab: target.page,
			...(target.year ? { year: String(target.year) } : {}),
		},
	}
}

function calendarTarget(text: string, today: string, intent: NonNullable<NavigationResult['intent']>) {
	const { period, view } = intent
	const explicit = calendarSelection(text, today)
	if (explicit.invalid) return
	const relative = period ? periodDate(period, today) : {}
	if (relative.invalid || (view && !['day', 'week', 'month', 'agenda'].includes(view))) return
	return {
		date: explicit.date ?? relative.date,
		...(explicit.at ? { at: explicit.at } : {}),
		view: explicit.view ?? view ?? relative.view,
	}
}

// Keep ASCII words and numbers whole, including when ASR inserts spaces
// inside a name. Matches the server's checks before we resolve a resource.
function matchesSpokenPhrase(turn: string, key: string) {
	const text = turn.normalize('NFKC').toLowerCase().replace(/\s+/gu, ' ')
	const word = (ch: string) => /[a-z0-9]/u.test(ch)
	for (let start = text.indexOf(key[0]); start !== -1; start = text.indexOf(key[0], start + 1)) {
		if (start > 0 && word(key[0]) && word(text[start - 1])) continue
		let matched = 0
		let end = start
		for (; matched < key.length && end < text.length; end++) {
			if (text[end] === key[matched]) matched++
			else if (text[end] !== ' ') break
		}
		if (matched === key.length && (end === text.length || !word(key[matched - 1]) || !word(text[end])))
			return true
	}
	return false
}

// Compare within one utterance at a time, accounting for ASR spacing,
// without treating fragments from different commands as a spoken resource.
export function groundedName(name: string, turns: string[]) {
	if (typeof name !== 'string' || name.length > 240) return false
	const compact = (value: string) => value.normalize('NFKC').toLowerCase().replace(/\s+/gu, '')
	const key = compact(name)
	return (
		key.length > 0 &&
		!/[\p{Cc}<>\\/]/u.test(name.normalize('NFKC')) &&
		turns.some((command) => command.split('\n').some((turn) => matchesSpokenPhrase(turn, key)))
	)
}

export function suggestedTargets(
	result: NavigationResult,
	text: string,
	today: string,
	previous: string[] = [],
): Target[] {
	const { intent, alternative } = result
	if (
		!intent ||
		intent.reference !== undefined ||
		intent.control !== undefined ||
		!isDestination(intent.page)
	)
		return []
	const {
		page,
		subject,
		in_project: inProject,
		current_project: current,
		column,
		section,
		file_type: fileType,
	} = intent
	if (fileType !== undefined && (!driveCollections.has(page) || !fileTypes.has(fileType))) return []
	const turns = page === 'driveFile' || page === 'driveProject' ? [text] : [text, ...previous]
	const filtered = page === 'notes' && (intent.period || intent.note_filter)
	let focus: DestinationFocus | undefined
	if (column !== undefined) {
		if (!subject || page !== 'board' || !groundedName(column, [text])) return []
		focus = { kind: 'column', name: column }
	}
	if (section !== undefined) {
		if ((!filtered && page !== 'note') || !['transcript', 'article', 'preview'].includes(section)) return []
		focus = { kind: 'noteSection', section }
	}
	if (subject !== undefined && ((!filtered && simpleRoute(page)) || !groundedName(subject, turns))) return []
	if ((page === 'note' || page === 'task' || page === 'driveFile') && !subject) return []
	if (current !== undefined && typeof current !== 'boolean') return []
	if (inProject !== undefined && (!groundedName(inProject, turns) || current)) return []
	if (inProject && page !== 'task') return []
	if (current && page !== 'task' && page !== 'driveProject') return []
	if (page === 'driveProject') {
		if (Boolean(subject) === Boolean(current)) return []
		if (current && !/(?:当前的?|本|这个|此|正在看的)\s*项目|\b(?:current|this|open) project\b/iu.test(text))
			return []
	}
	if (filtered && !intent.view) {
		const lookup = noteLookup(text, today, intent)
		return lookup ? [{ page, lookup, ...(focus ? { focus } : {}) }] : []
	}
	if (intent.note_filter !== undefined) return []
	if (page !== 'calendar' && (intent.period || intent.view)) return []
	const dates = page === 'calendar' ? calendarTarget(text, today, intent) : {}
	if (!dates) return []
	const matches: Target[] = [
		{
			page,
			...dates,
			...(subject ? { subject } : {}),
			...(fileType ? { fileType } : {}),
			...(inProject ? { inProject } : {}),
			...(current ? { current } : {}),
			...(focus ? { focus } : {}),
		},
	]
	if (
		result.suggest_only &&
		!inProject &&
		!current &&
		!fileType &&
		page !== 'driveProject' &&
		page !== 'driveFile' &&
		isDestination(alternative) &&
		alternative !== page
	) {
		matches.push({ page: alternative })
	}
	return matches
}
