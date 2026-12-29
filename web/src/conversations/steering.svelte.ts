import type { ChatTurn, Conversation, SteeringInputWritable } from '@sdk/types.gen'

export type Instruction = Required<SteeringInputWritable>
type Outcome = 'accepted' | 'refused' | 'unknown' | 'lost_access'
export type Delivery = (input: Instruction, signal: AbortSignal) => Promise<Outcome>
type Phase = 'queued' | 'sending' | Exclude<Outcome, 'accepted'> | 'stopped'
export type Item = Instruction & { state: Phase }
const limit = 16
export function received(turn: ChatTurn | undefined, row: Instruction) {
	return (
		turn?.id === row.turn_id &&
		turn.steering?.some(
			(receipt) => receipt.request_id === row.request_id && receipt.message === row.message,
		) === true
	)
}

// A POST can be delivered before the older SSE frame it overlapped.
// Never let a late frame lose a durable receipt or downgrade its status.
export function withSteering(incoming: ChatTurn, known: ChatTurn) {
	if (incoming.id !== known.id || !known.steering?.length) return incoming
	if (!incoming.steering?.length) return { ...incoming, steering: known.steering }
	const knownByKey = new Map(
		known.steering.filter((r) => r.request_id).map((item) => [item.request_id, item]),
	)
	const steering = incoming.steering.map((item) => {
		const previous = knownByKey.get(item.request_id)
		knownByKey.delete(item.request_id)
		return previous?.status === 'applied' ? previous : item
	})
	steering.push(...knownByKey.values())
	return { ...incoming, steering }
}

// One ordered queue for each live account and chat. Only the original turn
// may receive a retry, with the exact same request ID, body and authority.
// Navigation does not cancel a queued message. A hard reload never resends it.
export class Steering {
	entries = $state.raw<Item[]>([])
	get full() {
		return this.entries.length >= limit
	}
	private scope?: AbortController
	private pending = false
	private transmit?: Delivery
	private conversation = ''
	private stopped = false
	private beforeUnload = (event: BeforeUnloadEvent) => {
		event.preventDefault()
		event.returnValue = true
	}
	private set(rows: Item[]) {
		if (typeof window !== 'undefined') {
			if (!this.entries.length && rows.length) window.addEventListener('beforeunload', this.beforeUnload)
			if (this.entries.length && !rows.length) window.removeEventListener('beforeunload', this.beforeUnload)
		}
		this.entries = rows
	}
	dispose() {
		this.stopped = true
		this.scope?.abort()
		this.transmit = undefined
		this.set([])
	}
	enqueue(chat: string, turn: string, message: string, transmit: Delivery) {
		if (this.stopped || !message.trim() || !turn || !chat || this.full) return false
		if (this.conversation && this.conversation !== chat) return false
		this.conversation = chat
		this.transmit ??= transmit
		this.set([...this.entries, { state: 'queued', turn_id: turn, request_id: crypto.randomUUID(), message }])
		void this.pump()
		return true
	}
	private update(id: string, state?: Phase) {
		const item = this.entries.find((r) => r.request_id === id)
		if (!item || item.state === state) return
		this.set(
			state
				? this.entries.map((r) => (r === item ? { ...r, state } : r))
				: this.entries.filter((r) => r !== item),
		)
	}
	private async pump() {
		if (this.pending || this.stopped || !this.transmit) return
		this.pending = true
		try {
			while (this.entries.length && !this.stopped) {
				// Stop at the first uncertain receipt. Later corrections may
				// depend on that instruction, so don't allow them to overtake it.
				const first = this.entries[0]
				if (first.state !== 'queued') break
				const { turn_id, request_id, message } = first
				this.update(request_id, 'sending')
				const scope = (this.scope = new AbortController())
				const result = await this.transmit({ turn_id, request_id, message }, scope.signal).catch(
					() => 'unknown' as const,
				)
				if (this.stopped) break
				if (scope.signal.aborted && result !== 'accepted') continue
				if (result === 'lost_access') {
					this.set(this.entries.map((item) => ({ ...item, state: 'lost_access' })))
					break
				}
				if (
					result !== 'accepted' &&
					!this.entries.some((item) => item.request_id === request_id && item.state === 'sending')
				)
					continue
				this.update(request_id, result === 'accepted' ? undefined : result)
			}
		} finally {
			this.pending = false
			this.scope = undefined
			if (!this.entries.length) this.transmit = undefined
		}
	}
	stop(turn: string) {
		for (const item of this.entries) {
			if (item.turn_id === turn && (item.state === 'queued' || item.state === 'sending')) {
				if (item.state === 'sending') this.scope?.abort()
				this.update(item.request_id, 'stopped')
			}
		}
	}
	observe(chat: Conversation, complete = true) {
		if (!this.entries.length || chat.id !== this.conversation) return
		const active = chat.turns?.at(-1)
		for (const item of this.entries) {
			const matching = active?.id === item.turn_id ? active : chat.turns?.find((t) => t.id === item.turn_id)
			if (received(matching, item)) {
				// The stream can beat a large or stalled POST. Once a durable
				// receipt is visible, the next item need not wait for both.
				if (item.state === 'sending') this.scope?.abort()
				this.update(item.request_id)
			} else if (
				(complete || matching) &&
				item.state !== 'lost_access' &&
				(active?.id !== item.turn_id || active.status !== 'running')
			)
				this.update(item.request_id, 'stopped')
		}
		void this.pump()
	}
	retry(id: string, activeTurn?: string) {
		const first = this.entries[0]
		if (first?.request_id !== id || first.turn_id !== activeTurn || first.state !== 'unknown') return
		this.update(id, 'queued')
		void this.pump()
	}
	remove(id: string) {
		const item = this.entries.find((r) => r.request_id === id)
		if (!item || item.state === 'sending') return
		this.update(id)
		void this.pump()
	}
}
