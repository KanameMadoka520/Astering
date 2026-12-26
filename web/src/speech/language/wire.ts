import type { NavigationInterpretData, NotesLookupData, ProjectView } from '@sdk/types.gen'
export type { NavigationIntent, NavigationResult, VoiceAlias } from '@sdk/types.gen'
export type VoiceBinding = Pick<
	NavigationInterpretData['body'],
	'profile_id' | 'connection_id' | 'recent' | 'surface'
>
export type SpokenNoteSearch = NotesLookupData['body']
export type ProjectResponse = { views: ProjectView[]; is_favorite: boolean }
export type RouteLocationRaw = {
	name: string
	params?: Record<string, number | undefined>
	query?: Record<string, string | undefined>
	hash?: string
}
