import { openView } from '../core/viewLoader'

type Transcript = typeof import('./Transcript.svelte')
let code: Promise<Transcript> | undefined

export function loadTranscript(retry = false) {
	if (code && !retry) return code
	const pending = openView('conversations/Transcript', () => import('./Transcript.svelte'), retry)
	code = pending
	// A direct route can start loading before the reader is mounted.
	void pending.catch(() => undefined)
	return pending
}
