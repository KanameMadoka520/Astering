import type { RunResult } from '@sdk/types.gen'
import { Failure, type Session } from '../core/session'
import { status } from './companion'
import { remember } from './memory'

// One observer per running chat belongs to the login, not to the current
// route. A detached viewer drops its callback, but the job can still finish
// and reconcile any visible project. A different login never joins it.
type Follow = (lost: boolean) => void
type Read = (signal: AbortSignal, ledger: Receipts, connected: () => void) => Promise<boolean>
type Watch = {
	turn: string
	ledger: Receipts
	stop: () => void
	listeners: Set<Follow>
	lost: boolean
}
const sessions = new WeakMap<Session, Map<string, Watch>>()

export class Receipts {
	private seen = new Set<string>()
	constructor(
		readonly compact: boolean,
		existing?: RunResult,
	) {
		// A GET of an old turn and a review of a suspended turn both present
		// earlier receipts. Record those without replaying the old changes.
		if (!compact)
			for (const op of existing?.operations ?? []) {
				if (op.id && op.status === 'succeeded') this.seen.add(op.id)
			}
	}
	take(run?: RunResult): RunResult | undefined {
		if (this.compact || !run) return
		const operations: NonNullable<RunResult['operations']> = []
		for (const op of run.operations ?? []) {
			if (!op.id || this.seen.has(op.id) || op.external || op.status !== 'succeeded' || op.verified !== true)
				continue
			this.seen.add(op.id)
			operations.push(op)
		}
		if (!operations.length) return
		// The .81 action format has no operation ID. A run can repeat the
		// same arguments, e.g. two consecutive saves of the same version
		// name. Only pair the newest successful actions, at most once.
		const wanted = new Map<string, number>()
		for (const op of operations) {
			const key = op.tool + ' ' + op.arguments
			wanted.set(key, (wanted.get(key) ?? 0) + 1)
		}
		const actions: NonNullable<RunResult['actions']> = []
		for (let i = (run.actions?.length ?? 0) - 1; i >= 0 && wanted.size; i--) {
			const action = run.actions![i]
			if (!action.success) continue
			const key = action.tool + ' ' + action.arguments
			const count = wanted.get(key)
			if (!count) continue
			if (count === 1) wanted.delete(key)
			else wanted.set(key, count - 1)
			actions.push(action)
		}
		return { operations, actions: actions.reverse() }
	}
}

export function ledgerFor(s: Session, id: string, turn: string, compact: boolean, existing?: RunResult) {
	const active = sessions.get(s)?.get(id)
	return active?.turn === turn && active.ledger.compact === compact
		? active.ledger
		: new Receipts(compact, existing)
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
	ledger = ledgerFor(s, id, turn, compact),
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
	if (active?.turn === turn && active.ledger.compact === compact) {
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
	let timer: number | undefined
	const stop = () => {
		if (signal.aborted) return
		controller.abort()
		clearTimeout(timer)
		runs?.delete(id)
		remember(s, id)
		entry.listeners.clear()
	}
	const entry: Watch = { turn, ledger, lost: false, stop, listeners: new Set(listener ? [listener] : []) }
	runs.set(id, entry)
	remember(s, id, turn, compact)
	status(s, id, 'working')
	let attempts = 0
	function lost(value: boolean) {
		if (entry.lost === value) return
		entry.lost = value
		for (const listener of entry.listeners) listener(value)
	}
	function connected() {
		if (signal.aborted || s.signal.aborted) return
		lost(false)
		attempts = 0
	}
	async function listen() {
		if (signal.aborted || s.signal.aborted) return
		if (!s.site.online) {
			lost(true)
			const ready = s.site.listen((online) => {
				if (!online) return
				ready()
				void listen()
			}, signal)
			return
		}
		const start = performance.now()
		try {
			const done = await read(signal, ledger, connected)
			if (signal.aborted || s.signal.aborted) return
			connected()
			if (done) {
				stop()
				return
			}
			timer = window.setTimeout(() => void listen(), performance.now() - start >= 10000 ? 0 : 1500)
		} catch (error) {
			if (signal.aborted || s.signal.aborted) return
			if (error instanceof Failure && [400, 401, 403, 404].includes(error.status)) {
				forgetObserver(s, id)
				refresh()
				return
			}
			lost(true)
			timer = window.setTimeout(() => void listen(), Math.min(30000, 1500 * 2 ** Math.min(5, attempts++)))
		}
	}
	void listen()
	return () => {
		if (listener) entry.listeners.delete(listener)
	}
}
