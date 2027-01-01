export const directorySize = 30

export const noteScopes = ['all', 'mine', 'shared', 'incoming'] as const
export type NoteScope = (typeof noteScopes)[number]

export function noteScope(value: string | null): NoteScope {
	return noteScopes.find((scope) => scope === value) ?? 'all'
}

export function target(
	id: number,
	page = 1,
	match?: number,
	tab?: 'transcript' | 'preview',
	scope?: NoteScope,
) {
	const query = new URLSearchParams()
	if (scope && scope !== 'all') query.set('scope', scope)
	if (page > 1) query.set('page', String(page))
	if (id && match) query.set('segment', String(match))
	if (id && (match || tab)) query.set('section', match ? 'transcript' : tab!)
	return '/notes' + (id ? '/' + id : '') + (query.size ? '?' + query : '')
}
