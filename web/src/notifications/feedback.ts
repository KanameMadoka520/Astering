import { writable } from 'svelte/store'
import type { Task } from '@sdk/types.gen'

// These short confirmations belong to one signed-in browser session.
// Never group persistent inbox events by their text or keep task details here.
type Feedback = { kind: 'finished' | 'repeated'; count: number }
export class CompletionFeedback {
	private readonly current = writable<Feedback | undefined>()
	readonly subscribe = this.current.subscribe

	confirm(id: number, result: Task) {
		if (!id || result.id !== id) return
		const kind = result.done
			? 'finished'
			: result.repeat_after || result.repeat_mode === 1
				? 'repeated'
				: undefined
		if (kind) this.current.update((prior) => ({ kind, count: prior?.kind === kind ? prior.count + 1 : 1 }))
	}

	clear() {
		this.current.set(undefined)
	}
}
