import type { PagePath } from '../shell/pages'

// Only stable section names are kept in the current signed-in shell.
// URLs, article IDs, search queries and project names are deliberately absent.
export const stations = [
	['home', '/', '工作台', 'Home'],
	['projects', '/projects', '项目', 'Projects'],
	['calendar', '/calendar', '日历', 'Calendar'],
	['notes', '/notes', '笔记', 'Notes'],
	['compass', '/compass', '星图', 'Compass'],
	['ai', '/ai', '阿罗娜', 'Arona'],
	['drive', '/drive', '网盘', 'Drive'],
	['automations', '/automations', '自动化', 'Automate'],
] as const satisfies readonly (readonly [string, PagePath, string, string])[]

export type Station = (typeof stations)[number][0]

export function locationOf(name: string): Station | undefined {
	switch (name) {
		case 'project':
		case 'projectAction':
		case 'projectHooks':
		case 'layouts':
		case 'background':
		case 'history':
		case 'task':
		case 'versions':
		case 'filters':
		case 'share':
		case 'teams':
		case 'labels':
			return 'projects'
		case 'timeTracking':
		case 'upcoming':
			return 'calendar'
		case 'aiSettings':
			return 'ai'
		case 'storage':
			return 'drive'
		default:
			return stations.find((s) => s[0] === name)?.[0]
	}
}

export function recordVisit(visits: Station[], next: Station | undefined, enabled: boolean) {
	if (!enabled) return []
	if (!next || next === visits[0]) return visits
	return [next, ...visits.filter((item) => item !== next)].slice(0, 5)
}
