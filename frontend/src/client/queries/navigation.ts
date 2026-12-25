import {queryOptions} from '@tanstack/vue-query'

import {
	navigationCapabilities,
	navigationInterpret,
	navigationTranscribe,
	notesLookup,
	type NotesLookupData,
	voiceAliases,
	voiceAliasesSave,
	voiceControlOptions,
	type NavigationCapabilities,
	type NavigationIntent,
	type NavigationInterpretData,
	type NavigationResult,
	type NavigationTranscribeData,
	type VoiceAlias,
	type VoiceAliasBook,
	type VoiceOptions,
	type VoiceTurn,
} from '@/client/generated'
import {
	assertClientRequestContext,
	captureClientRequestContext,
	type ClientRequestContext,
} from '@/client/requestContext'
import {contextFetch} from '@/client/requestContextFetch'
import {nextShareRefresh} from './aiConnectionEvents'

export type {
	NavigationCapabilities,
	NavigationIntent,
	NavigationResult,
	VoiceAlias,
	VoiceAliasBook,
	VoiceOptions,
	VoiceTurn,
}

export type CommandSource = NonNullable<NavigationTranscribeData['body']['source']>
export type CommandMethod = NonNullable<NavigationInterpretData['body']['method']>
export type SiteEngine = NonNullable<NavigationTranscribeData['body']['site_engine']>
export type VoiceBinding = Pick<NavigationInterpretData['body'], 'profile_id' | 'connection_id' | 'recent' | 'surface'>

export function voiceOptionsQuery() {
	return queryOptions({
		queryKey: ['navigation', 'options'] as const,
		queryFn: async ({signal}): Promise<VoiceOptions> => {
			const owner = captureClientRequestContext()
			const {data} = await voiceControlOptions({signal, fetch: contextFetch(owner)})
			signal.throwIfAborted()
			assertClientRequestContext(owner)
			return data
		},
		meta: {handlesError: true},
		staleTime: 0,
		gcTime: 0,
		refetchInterval: ({state: {data}}) => nextShareRefresh([
			...(data?.speech ?? []),
			...(data?.profiles ?? []),
		]),
		retry: false,
	})
}

export function navigationCapabilitiesQuery() {
	return queryOptions({
		queryKey: ['navigation', 'capabilities'] as const,
		gcTime: 0,
		queryFn: async ({signal}): Promise<NavigationCapabilities> => {
			const owner = captureClientRequestContext()
			const {data} = await navigationCapabilities({signal, fetch: contextFetch(owner)})
			signal.throwIfAborted()
			assertClientRequestContext(owner)
			return data
		},
		meta: {handlesError: true},
		staleTime: 0,
		retry: false,
	})
}

// Unlike a resource read or chat mutation, neither the audio nor the words
// belong in the query/mutation cache. These calls are never automatically replayed.
export async function transcribeCommand(
	source: CommandSource,
	audio: string,
	signal: AbortSignal,
	choice?: Pick<NavigationTranscribeData['body'], 'connection_id' | 'site_engine'>,
): Promise<string> {
	const owner = captureClientRequestContext()
	signal.throwIfAborted()
	const {data} = await navigationTranscribe({
		fetch: contextFetch(owner),
		body: {
			source,
			audio,
			...choice,
		},
		signal,
	})
	signal.throwIfAborted()
	assertClientRequestContext(owner)
	return data.text?.trim() ?? ''
}

export async function interpretCommand(
	method: CommandMethod,
	text: string,
	signal: AbortSignal,
	binding?: VoiceBinding,
): Promise<NavigationResult> {
	const owner = captureClientRequestContext()
	signal.throwIfAborted()
	const {data} = await navigationInterpret({
		fetch: contextFetch(owner),
		body: {
			method,
			text,
			...binding,
		},
		signal,
	})
	signal.throwIfAborted()
	assertClientRequestContext(owner)
	return data
}

export type SpokenNoteSearch = NotesLookupData['body']

// Voice searches are transient and may include a private phrase. Do not
// place one in a query key, browser URL or the normal notebook list cache.
export async function lookupSpokenNotes(body: SpokenNoteSearch, signal: AbortSignal) {
	const owner = captureClientRequestContext()
	signal.throwIfAborted()
	const {data} = await notesLookup({body, signal, fetch: contextFetch(owner)})
	signal.throwIfAborted()
	assertClientRequestContext(owner)
	return {
		items: (data.items ?? []).flatMap(item =>
			item.id && Number.isSafeInteger(item.id) && item.id > 0 && item.title
				? [{...item, id: item.id, title: item.title}] : []),
		more: (data.total_pages ?? 1) > 1,
	}
}

export function voiceAliasesQuery(owner = captureClientRequestContext()) {
	return queryOptions({
		queryKey: ['navigation', 'aliases'] as const,
		queryFn: async ({signal}): Promise<VoiceAliasBook> => {
			assertClientRequestContext(owner)
			const {data} = await voiceAliases({signal, fetch: contextFetch(owner)})
			signal.throwIfAborted()
			assertClientRequestContext(owner)
			return data
		},
		meta: {handlesError: true},
		staleTime: 0,
		gcTime: 0,
		retry: false,
	})
}

export async function saveVoiceAliases(
	owner: ClientRequestContext,
	body: Pick<VoiceAliasBook, 'revision' | 'aliases'>,
) {
	assertClientRequestContext(owner)
	const {data} = await voiceAliasesSave({body, fetch: contextFetch(owner)})
	assertClientRequestContext(owner)
	return data
}
