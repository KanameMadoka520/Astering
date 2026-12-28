export const directorySize = 30

export function target(id: number, page = 1, match?: number, tab?: 'transcript' | 'preview') {
	const query = new URLSearchParams()
	if (page > 1) query.set('page', String(page))
	if (id && match) query.set('segment', String(match))
	if (id && (match || tab)) query.set('section', match ? 'transcript' : tab!)
	return '/notes' + (id ? '/' + id : '') + (query.size ? '?' + query : '')
}
