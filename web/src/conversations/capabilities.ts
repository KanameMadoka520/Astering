import type { ListedModel } from '@sdk/types.gen'

export interface Capabilities {
	context?: number
	output?: number
	input?: 'image' | 'text'
}

function limit(value?: number) {
	return value && value > 0 && Number.isSafeInteger(value) ? value : undefined
}

// Treat the provider catalog as hints. Never change authentication, address,
// protocol, output parameter, auto-compaction or tool access from catalog data.
export function reported(entry?: ListedModel): Capabilities | undefined {
	if (!entry) return
	const context = limit(entry.context_window)
	const output = limit(entry.max_output_tokens)
	const kinds = entry.input_types
	const input =
		Array.isArray(kinds) && kinds.includes('text') ? (kinds.includes('image') ? 'image' : 'text') : undefined
	if (context || output || input) return { context, output, input }
}
