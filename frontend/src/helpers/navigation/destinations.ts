import type {RouteLocationRaw} from 'vue-router'

import type {NavigationResult} from '@/client/queries/navigation'
import {calendarSelection, periodDate} from './dates'
import type {Destination, Target} from './parse'

// This is the entire address space a speech command or model can reach.
// Query text, paths, URLs and IDs from a model never enter the router.
const aiSettings = (tab: 'chat' | 'transcription' | 'roles' | 'mcp') => ({
	name: 'user.settings.ai',
	query: {tab},
})

const simple = {
	home: {name: 'home'},
	open: {name: 'home', query: {view: 'current'}},
	today: {name: 'home', query: {view: 'today'}},
	overdue: {name: 'home', query: {view: 'overdue'}},
	upcoming: {name: 'tasks.range'},
	projects: {name: 'projects.index'},
	notes: {name: 'notes'},
	drive: {name: 'drive'},
	arona: {name: 'tcy-ai'},
	aronaPreferences: {
		name: 'tcy-ai',
		query: {panel: 'preferences'},
	},
	automations: {name: 'automations'},
	labels: {name: 'labels.index'},
	teams: {name: 'teams.index'},
	settings: {name: 'user.settings.general'},
	storage: {name: 'user.settings.storage'},
	sessions: {name: 'user.settings.sessions'},
	push: {name: 'user.settings.push'},
	showcase: {name: 'user.settings.showcase'},
	profile: {name: 'user.settings.avatar'},
	email: {name: 'user.settings.email-update'},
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

const dynamic: Record<Exclude<Destination, keyof typeof simple | keyof typeof sections | keyof typeof viewKinds>, true> = {
	calendar: true,
	timeline: true,
	lifecycle: true,
	compass: true,
	project: true,
	versions: true,
	task: true,
	note: true,
}

export function isDestination(value: unknown): value is Destination {
	return typeof value === 'string' && (
		Object.hasOwn(simple, value) ||
		Object.hasOwn(viewKinds, value) ||
		Object.hasOwn(sections, value) ||
		Object.hasOwn(dynamic, value)
	)
}

export function simpleRoute(page: Destination): RouteLocationRaw | undefined {
	if (Object.hasOwn(simple, page)) return simple[page as keyof typeof simple]
}

export function datedRoute(target: Target, projectId?: number): RouteLocationRaw {
	const project = projectId ? {project: String(projectId)} : {}
	if (target.page === 'calendar') {
		return {
			name: 'calendar',
			query: {
				...project,
				...(target.date ? {date: target.date} : {}),
				...(target.at ? {at: target.at} : {}),
				...(target.view ? {view: target.view} : {}),
			},
		}
	}
	return {
		name: 'projects.history',
		query: {
			...project,
			tab: target.page,
			...(target.year ? {year: String(target.year)} : {}),
		},
	}
}

function calendarTarget(text: string, today: string, intent: NonNullable<NavigationResult['intent']>) {
	const {period, view} = intent
	const explicit = calendarSelection(text, today)
	if (explicit.invalid) return
	const relative = period ? periodDate(period, today) : {}
	if (relative.invalid || view && !['day', 'week', 'month', 'agenda'].includes(view)) return
	return {
		date: explicit.date ?? relative.date,
		...(explicit.at ? {at: explicit.at} : {}),
		view: explicit.view ?? view ?? relative.view,
	}
}

export function suggestedTargets(result: NavigationResult, text: string, today: string, previous: string[] = []): Target[] {
	const {intent, alternative} = result
	if (!intent || intent.reference !== undefined || !isDestination(intent.page)) return []
	const {page, subject} = intent
	if (subject && (typeof subject !== 'string' || subject.length > 240 ||
		/[\p{Cc}<>\\/]/u.test(subject) ||
		![text, ...previous].some(command => command.toLowerCase().includes(subject.toLowerCase())))) return []
	if (page !== 'calendar' && (intent.period || intent.view)) return []
	const dates = page === 'calendar' ? calendarTarget(text, today, intent) : {}
	if (!dates) return []
	const matches: Target[] = [{page, ...dates, ...(subject ? {subject} : {})}]
	if (result.suggest_only && isDestination(alternative) && alternative !== page) {
		matches.push({page: alternative})
	}
	return matches
}
