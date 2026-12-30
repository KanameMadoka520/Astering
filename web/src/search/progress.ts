import type { Session } from '../core/session'
import { cloudValue, saveCloud, seedCloud } from '../core/cloudPreferences'

export const topics = ['basics', 'ai', 'showcase'] as const
export type Topic = (typeof topics)[number]
export function progressKey(server: string, id: number) {
	return 'tcymc-guides:v1:' + encodeURIComponent(server) + ':' + id
}
export function loadProgress(key: string, session?: Session): { welcomed: boolean; completed: Topic[] } {
	const saved = cloudValue(session, 'guide.progress')
	if (saved && typeof saved === 'object') {
		const flags = saved as Record<string, unknown>
		return { welcomed: flags.welcomed === true, completed: topics.filter((t) => flags[t] === true) }
	}
	try {
		const value = JSON.parse(localStorage.getItem(key) ?? '{}')
		const legacy = {
			welcomed: value?.welcomed === true,
			completed: topics.filter((topic) => Array.isArray(value?.completed) && value.completed.includes(topic)),
		}
		if (legacy.welcomed) seedCloud(session, 'guide.progress', flags(legacy.completed))
		return legacy
	} catch {
		return { welcomed: false, completed: [] }
	}
}
function flags(completed: Topic[]) {
	return { welcomed: true, ...Object.fromEntries(topics.filter((t) => completed.includes(t)).map((t) => [t, true])) }
}
export function saveProgress(key: string, completed: Topic[], session?: Session) {
	saveCloud(session, 'guide.progress', flags(completed))
	try {
		localStorage.setItem(key, JSON.stringify({ welcomed: true, completed }))
	} catch {
		/* Progress is optional. */
	}
}
