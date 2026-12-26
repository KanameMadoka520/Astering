import type { RunResult } from '@sdk/types.gen'
import { Failure, type Session } from '../core/session'
import { status } from './companion'
import { remember } from './memory'

// One observer per running chat belongs to the login, not to the current
// route. A detached viewer drops its callback, but the job can still finish
// and reconcile any visible project. A different login never joins it.
type Follow = (lost: boolean) => void
type Read = (signal: AbortSignal, ledger: Receipts) => Promise<boolean>
type Watch = {
	turn: string
	stop: () => void
	listeners: Set<Follow>
	lost: boolean
}
const sessions = new WeakMap<Session, Map<string, Watch>>()

export class Receipts {
	private seen = new Set<string>()
	constructor(private compact: boolean) {}
	changed(run?: RunResult) {
		if (this.compact || !run) return false
		let changed = false
		for (const op of run.operations ?? []) {
			if (!op.id || this.seen.has(op.id) || op.external || op.status !== 'succeeded' || op.verified !== true)
				continue
			this.seen.add(op.id)
			changed = true
		}
		return changed
	}
}

export function forgetObserver(s: Session, id: string) {
	sessions.get(s)?.get(id)?.stop()
	status(s, id, '')
}
export function follow(
	s: Session,
	id: string,
	turn: string,
	compact: boolean,
	read: Read,
	refresh: () => void,
	listener?: Follow,
) {
	const noop = () => {}
	if (s.signal.aborted || !id || !turn) return noop
	let runs = sessions.get(s)
	if (!runs) {
		runs = new Map()
		sessions.set(s, runs)
		s.signal.addEventListener(
			'abort',
			() => {
				for (const entry of runs!.values()) entry.stop()
				sessions.delete(s)
			},
			{ once: true },
		)
	}
	const active = runs.get(id)
	if (active?.turn === turn) {
		if (listener) {
			active.listeners.add(listener)
			listener(active.lost)
			return () => {
				active.listeners.delete(listener)
			}
		}
		return noop
	}
	active?.stop()
	const controller = new AbortController()
	const signal = controller.signal
	const ledger = new Receipts(compact)
	let timer: number | undefined
	const stop = () => {
		if (signal.aborted) return
		controller.abort()
		clearTimeout(timer)
		runs?.delete(id)
		remember(s, id)
		entry.listeners.clear()
	}
	const entry: Watch = { turn, lost: false, stop, listeners: new Set(listener ? [listener] : []) }
	runs.set(id, entry)
	remember(s, id, turn, compact)
	status(s, id, 'working')
	let attempts = 0
	function lost(value: boolean) {
		if (entry.lost === value) return
		entry.lost = value
		for (const listener of entry.listeners) listener(value)
	}
	async function listen() {
		if (signal.aborted || s.signal.aborted) return
		if (!navigator.onLine) {
			lost(true)
			window.addEventListener('online', () => void listen(), { signal, once: true })
			return
		}
		const start = performance.now()
		try {
			const done = await read(signal, ledger)
			if (signal.aborted || s.signal.aborted) return
			if (done) {
				stop()
				return
			}
			lost(false)
			attempts = 0
			timer = window.setTimeout(() => void listen(), performance.now() - start >= 10000 ? 0 : 1500)
		} catch (error) {
			if (signal.aborted || s.signal.aborted) return
			if (error instanceof Failure && [400, 401, 403, 404].includes(error.status)) {
				forgetObserver(s, id)
				refresh()
				return
			}
			lost(true)
			refresh()
			timer = window.setTimeout(() => void listen(), Math.min(30000, 1500 * 2 ** Math.min(5, attempts++)))
		}
	}
	void listen()
	return () => {
		if (listener) entry.listeners.delete(listener)
	}
}
