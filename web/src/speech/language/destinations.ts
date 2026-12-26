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

const simple = {
	home: { name: 'home' },
	open: { name: 'home', query: { view: 'current' } },
	today: { name: 'home', query: { view: 'today' } },
	overdue: { name: 'home', query: { view: 'overdue' } },
	upcoming: { name: 'tasks.range' },
	projects: { name: 'projects.index' },
	notes: { name: 'notes' },
	drive: { name: 'drive' },
	driveTrash: { name: 'drive', query: { show: 'trash' } },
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

export function simpleRoute(page: Destination): RouteLocationRaw | undefined {
	if (Object.hasOwn(simple, page)) return simple[page as keyof typeof simple]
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
	const { page, subject, in_project: inProject, current_project: current, column, section } = intent
	const turns = [text, ...previous]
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
	if ((page === 'note' || page === 'task') && !subject) return []
	if (current !== undefined && typeof current !== 'boolean') return []
	if (inProject !== undefined && (!groundedName(inProject, turns) || current)) return []
	if ((inProject || current) && page !== 'task') return []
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
			...(inProject ? { inProject } : {}),
			...(current ? { current } : {}),
			...(focus ? { focus } : {}),
		},
	]
	if (result.suggest_only && !inProject && !current && isDestination(alternative) && alternative !== page) {
		matches.push({ page: alternative })
	}
	return matches
}
