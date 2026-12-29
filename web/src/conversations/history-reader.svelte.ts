import type { Conversation } from '@sdk/types.gen'
import { Failure, type Session } from '../core/session'
import { cacheRecord, fetchRecord } from './api'
import {
	historyChanged,
	historyDenied,
	historyPageSize,
	readWindow,
	supportsHistoryWindow,
	type HistoryWindow,
	type PageRequest,
} from './history-window'

const retainedTurns = 6 * historyPageSize
type Direction = 'older' | 'newer' | 'jump'
type Receipt = { latest_reply_id?: string; unread?: boolean }

function contains(page: HistoryWindow, index: number) {
	return page.start <= index && index < page.start + page.conversation.turns.length
}

function combine(current: HistoryWindow, incoming: HistoryWindow, direction: Direction): HistoryWindow {
	if (direction === 'jump') return incoming
	const [first, last] = direction === 'older' ? [incoming, current] : [current, incoming]
	if (
		first.revision !== last.revision ||
		first.total_turns !== last.total_turns ||
		first.start + first.conversation.turns.length !== last.start
	)
		throw new Error('inconsistent_history_window')
	const joined = [...first.conversation.turns, ...last.conversation.turns]
	if (new Set(joined.map((turn) => turn.id)).size !== joined.length)
		throw new Error('overlapping_history_window')
	const cut = direction === 'newer' ? Math.max(0, joined.length - retainedTurns) : 0
	return {
		...incoming,
		start: first.start + cut,
		conversation: { ...incoming.conversation, turns: joined.slice(cut, cut + retainedTurns) },
	}
}

export class HistoryReader {
	readonly session: Session
	readonly id: string
	mode = $state<'opening' | 'window' | 'full'>('opening')
	seeded = $state(false)
	// Shared with the complete query until its observer receives the same record.
	fullSnapshot = $state.raw<Conversation | null>()
	head = $state.raw<HistoryWindow>()
	page = $state.raw<HistoryWindow>()
	openError = $state.raw<unknown>()
	pageError = $state.raw<unknown>()
	loading = $state(false)
	private request?: AbortController
	private closed = false
	private legacyPath = false
	private promoting = false
	private pendingRefresh = false
	private visibleIndex?: number
	private retryPage?: () => Promise<boolean>

	constructor(session: Session, id: string) {
		this.session = session
		this.id = id
	}

	close() {
		this.closed = true
		this.request?.abort()
		this.head = undefined
		this.page = undefined
		this.fullSnapshot = undefined
		this.retryPage = undefined
	}

	private async run(action: (signal: AbortSignal) => Promise<void>, opening = false) {
		if (!this.id || this.closed || this.session.signal.aborted) return false
		this.request?.abort()
		const request = new AbortController()
		this.request = request
		const signal = AbortSignal.any([request.signal, this.session.signal])
		this.loading = true
		this.openError = this.pageError = undefined
		try {
			await action(signal)
			return !signal.aborted
		} catch (error) {
			if (signal.aborted) return false
			if (opening || historyDenied(error)) {
				this.openError = error
				this.head = this.page = undefined
				this.mode = 'opening'
			} else this.pageError = error
			return false
		} finally {
			if (this.request === request) {
				this.request = undefined
				this.loading = false
			}
		}
	}

	private complete(conversation: Conversation, signal: AbortSignal) {
		signal.throwIfAborted()
		this.session.check()
		this.fullSnapshot = cacheRecord(this.session, this.id, conversation)
		this.seeded = true
		this.mode = 'full'
		this.page = this.head = undefined
		this.retryPage = undefined
	}

	private async slice(signal: AbortSignal, request?: PageRequest) {
		if (!this.legacyPath) {
			try {
				const result = await readWindow(this.session, this.id, signal, request)
				if (result.mode === 'window') return result
				this.complete(result.conversation, signal)
				return
			} catch (error) {
				if (!(error instanceof Failure && [404, 405].includes(error.status))) throw error
				signal.throwIfAborted()
				this.legacyPath = true
			}
		}
		this.complete(await fetchRecord(this.session, this.id, signal), signal)
	}

	async open(readingIndex?: number) {
		if (!this.id || this.mode === 'full') return
		await this.run(async (signal) => {
			const cached = cacheRecord(this.session, this.id)
			if (cached) {
				this.fullSnapshot = cached
				this.mode = 'full'
				return
			}
			const supported = await supportsHistoryWindow(this.session).catch(() => false)
			signal.throwIfAborted()
			if (supported) {
				const result = await this.slice(signal)
				if (result) {
					let active = result
					if (readingIndex !== undefined) {
						const target = Math.min(readingIndex, result.total_turns - 1)
						if (!contains(result, target)) {
							try {
								const previous = await this.around(target, result, signal)
								if (!previous && this.seeded) return
								if (previous) active = previous
							} catch (error) {
								signal.throwIfAborted()
								if (historyDenied(error)) throw error
								// The mounted transcript can retry through its normal history path.
							}
						}
					}
					this.mode = 'window'
					this.head = result
					this.page = active
				}
			} else {
				this.complete(await fetchRecord(this.session, this.id, signal), signal)
			}
		}, true)
	}

	attached(conversation: Conversation | null | undefined) {
		if (conversation !== undefined && (!conversation || conversation.id === this.id))
			this.fullSnapshot = undefined
	}

	async full() {
		if (this.mode === 'full') return true
		if (this.promoting) return false
		this.promoting = true
		this.retryPage = () => this.full()
		try {
			return await this.run(async (signal) =>
				this.complete(await fetchRecord(this.session, this.id, signal), signal),
			)
		} finally {
			this.promoting = false
			this.refreshPending()
		}
	}

	position(index: number) {
		this.visibleIndex = index
	}

	private async around(index: number, head: HistoryWindow, signal: AbortSignal) {
		const page = await this.slice(signal, {
			start: Math.floor(index / historyPageSize) * historyPageSize,
			limit: historyPageSize,
			revision: head.revision,
		})
		if (page && page.total_turns !== head.total_turns) throw new Error('inconsistent_history_window')
		return page
	}

	async refresh(afterRequest = false) {
		if (this.mode !== 'window') return
		if (this.loading) {
			if (afterRequest) this.pendingRefresh = true
			return
		}
		this.retryPage = async () => {
			await this.refresh()
			return !this.pageError
		}
		await this.run(async (signal) => {
			const latest = await this.slice(signal)
			if (!latest) return
			const active = this.page
			const previous = this.head
			const index = this.visibleIndex
			if (
				active &&
				active !== previous &&
				active.revision !== latest.revision &&
				index !== undefined &&
				contains(active, index) &&
				index < latest.total_turns &&
				!contains(latest, index)
			) {
				const page = await this.around(index, latest, signal)
				if (page) {
					this.page = page
					this.head = latest
				}
				return
			}
			this.head = latest
			if (!active || active.revision !== latest.revision || active === previous) this.page = latest
		})
		this.refreshPending()
	}

	private refreshPending() {
		if (!this.pendingRefresh || this.loading) return
		this.pendingRefresh = false
		void this.refresh()
	}

	metadata(fields: Pick<Conversation, 'title' | 'archived' | 'pinned'>) {
		const head = this.head
		if (!head) return
		this.head = { ...head, conversation: { ...head.conversation, ...fields } }
		if (this.page === head) this.page = this.head
		if (this.loading) this.pendingRefresh = true
	}

	async load(index: number, direction: Direction): Promise<boolean> {
		const head = this.head
		const active = this.page
		if (
			this.promoting ||
			!head ||
			!active ||
			!Number.isSafeInteger(index) ||
			index < 0 ||
			index >= head.total_turns
		)
			return false
		if (contains(active, index)) {
			if (direction === 'jump' && this.loading) await this.run(async () => {})
			return true
		}
		this.retryPage = () => this.load(index, direction)
		const loaded = await this.run(async (signal) => {
			if (direction === 'jump' && contains(head, index)) {
				this.page = head
				return
			}
			const start =
				direction === 'older'
					? Math.max(0, active.start - historyPageSize)
					: direction === 'newer'
						? active.start + active.conversation.turns.length
						: Math.floor(index / historyPageSize) * historyPageSize
			const limit = direction === 'older' ? active.start - start : historyPageSize
			try {
				const result = await this.slice(signal, { start, limit, revision: head.revision })
				if (!result) return
				if (result.total_turns !== head.total_turns) throw new Error('inconsistent_history_window')
				this.page = combine(active, result, direction)
			} catch (error) {
				if (!historyChanged(error)) throw error
				const latest = await this.slice(signal)
				if (!latest) return
				this.head = this.page = latest
				const requested = Math.min(index, latest.total_turns - 1)
				if (contains(latest, requested)) return
				this.page = await this.around(requested, latest, signal)
			}
		})
		this.refreshPending()
		return loaded
	}

	retry() {
		return this.retryPage?.()
	}

	acknowledged(version: string, result?: Receipt) {
		const head = this.head
		if (!head || head.conversation.latest_reply_id !== version) return
		if (result?.latest_reply_id === version) {
			this.head = { ...head, conversation: { ...head.conversation, unread: result.unread } }
			if (this.page === head) this.page = this.head
			if (this.loading) this.pendingRefresh = true
		} else void this.refresh(true)
	}
}
