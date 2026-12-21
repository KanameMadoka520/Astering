import {queryOptions} from '@tanstack/vue-query'

import {
	navigationCapabilities,
	navigationInterpret,
	navigationTranscribe,
	voiceControlOptions,
	type NavigationCapabilities,
	type NavigationIntent,
	type NavigationInterpretData,
	type NavigationResult,
	type NavigationTranscribeData,
	type VoiceOptions,
	type VoiceTurn,
} from '@/client/generated'
import {
	assertClientRequestContext,
	captureClientRequestContext,
} from '@/client/requestContext'
import {contextFetch} from '@/client/requestContextFetch'
import {nextShareRefresh} from './aiConnectionEvents'

export type {
	NavigationCapabilities,
	NavigationIntent,
	NavigationResult,
	VoiceOptions,
	VoiceTurn,
}

export type CommandSource = NonNullable<NavigationTranscribeData['body']['source']>
export type CommandMethod = NonNullable<NavigationInterpretData['body']['method']>
export type SiteEngine = NonNullable<NavigationTranscribeData['body']['site_engine']>
export type VoiceBinding = Pick<NavigationInterpretData['body'], 'profile_id' | 'connection_id' | 'recent'>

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
