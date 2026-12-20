import {queryOptions} from '@tanstack/vue-query'

import {
	navigationCapabilities,
	navigationInterpret,
	navigationTranscribe,
	type NavigationCapabilities,
	type NavigationIntent,
	type NavigationInterpretData,
	type NavigationResult,
	type NavigationTranscribeData,
} from '@/client/generated'
import {
	assertClientRequestContext,
	captureClientRequestContext,
} from '@/client/requestContext'

export type {
	NavigationCapabilities,
	NavigationIntent,
	NavigationResult,
}

export type CommandSource = NonNullable<NavigationTranscribeData['body']['source']>
export type CommandMethod = NonNullable<NavigationInterpretData['body']['method']>

export function navigationCapabilitiesQuery() {
	return queryOptions({
		queryKey: ['navigation', 'capabilities'] as const,
		queryFn: async ({signal}): Promise<NavigationCapabilities> => {
			const owner = captureClientRequestContext()
			const {data} = await navigationCapabilities({signal})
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
): Promise<string> {
	const owner = captureClientRequestContext()
	signal.throwIfAborted()
	const {data} = await navigationTranscribe({
		body: {source, audio},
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
): Promise<NavigationResult> {
	const owner = captureClientRequestContext()
	signal.throwIfAborted()
	const {data} = await navigationInterpret({
		body: {method, text},
		signal,
	})
	signal.throwIfAborted()
	assertClientRequestContext(owner)
	return data
}
