export const topics = ['basics', 'ai', 'showcase'] as const
export type Topic = (typeof topics)[number]
export function progressKey(server: string, id: number) {
	return 'tcymc-guides:v1:' + encodeURIComponent(server) + ':' + id
}
export function loadProgress(key: string): { welcomed: boolean; completed: Topic[] } {
	try {
		const value = JSON.parse(localStorage.getItem(key) ?? '{}')
		return {
			welcomed: value?.welcomed === true,
			completed: topics.filter((topic) => Array.isArray(value?.completed) && value.completed.includes(topic)),
		}
	} catch {
		return { welcomed: false, completed: [] }
	}
}
export function saveProgress(key: string, completed: Topic[]) {
	try {
		localStorage.setItem(key, JSON.stringify({ welcomed: true, completed }))
	} catch {
		/* Progress is optional. */
	}
}
