import { openView } from '../core/viewLoader'

export type MessageRenderer = typeof import('./Message.svelte')
type Transcript = {
	default: (typeof import('./Transcript.svelte'))['default']
	renderer: MessageRenderer
}
let code: Promise<Transcript> | undefined
let renderer: Promise<MessageRenderer> | undefined

// Keep the formatter out of the landing page's static imports. A failed
// submodule can otherwise prevent opening the composer for the whole tab.
export function loadMessage(retry = false) {
	if (renderer && !retry) return renderer
	const next = openView('conversations/Message', () => import('./Message.svelte'), retry)
	renderer = next
	void next.catch(() => {
		if (renderer === next) renderer = undefined
	})
	return next
}

export function anticipateFormatting() {
	const link = (navigator as Navigator & { connection?: { saveData?: boolean; effectiveType?: string } })
		.connection
	if (link?.saveData || ['slow-2g', '2g'].includes(link?.effectiveType ?? '')) return false
	void loadMessage().then(
		(module) => module.prepareFormatting(),
		() => {}, // The transcript offers an explicit retry when actually opened.
	)
	return true
}

export function loadTranscript(retry = false) {
	if (code && !retry) return code
	const pending = Promise.all([
		openView('conversations/Transcript', () => import('./Transcript.svelte'), retry),
		loadMessage(retry),
	]).then(([module, renderer]) => ({ default: module.default, renderer }))
	code = pending
	// A prefetch can fail before the reader is mounted. Preserve the error
	// for current readers only. A future route can use a repaired renderer.
	void pending.catch(() => {
		if (code === pending) code = undefined
	})
	return pending
}
