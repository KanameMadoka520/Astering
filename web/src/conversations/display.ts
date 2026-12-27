import { writable, type Readable } from 'svelte/store'
import type { RunResult, ModelStep, Action } from '@sdk/types.gen'
import type { Session } from '../core/session'

// Preserve .81's field names, but expandReasoning only shows public request metrics.
export const defaults = Object.freeze({
	showIntermediate: true,
	expandReasoning: false,
	expandToolDetails: false,
})
export type Option = keyof typeof defaults
export type Display = Record<Option, boolean>
type Board = Readable<Display> & {
	set: (field: Option, value: boolean) => void
	reset: () => void
}

export function displayKey(url: string, user: number) {
	return 'arona-display:v1:' + JSON.stringify([url, 1, user])
}

export function parseDisplay(raw: string | null): Display {
	const out: Display = { ...defaults }
	if (raw)
		try {
			const value = JSON.parse(raw)
			for (const key of Object.keys(defaults) as Option[]) {
				if (typeof value?.[key] === 'boolean') out[key] = value[key]
			}
		} catch {
			/* malformed device preference */
		}
	return out
}

const settings = new WeakMap<Session, Board>()

export function display(session: Session): Board {
	const previous = settings.get(session)
	if (previous) return previous
	const id = session.user?.id
	const keys =
		!session.guest && id && Number.isSafeInteger(id) && id > 0
			? [displayKey('/api/v2', id), displayKey(location.origin + '/api/v2', id)]
			: []
	function read() {
		for (const key of keys) {
			try {
				const raw = localStorage.getItem(key)
				if (raw !== null) return parseDisplay(raw)
			} catch {
				/* private windows may disallow storage */
			}
		}
		return { ...defaults }
	}
	const store = writable<Display>(read())
	const result: Board = {
		subscribe: store.subscribe,
		set(field, value) {
			if (session.signal.aborted) return
			store.update((state) => {
				const next = { ...state, [field]: value }
				if (keys[0])
					try {
						localStorage.setItem(keys[0], JSON.stringify(next))
					} catch {
						/* in-memory only */
					}
				return next
			})
		},
		reset() {
			if (session.signal.aborted) return
			for (const key of keys)
				try {
					localStorage.removeItem(key)
				} catch {
					/* in-memory only */
				}
			store.set({ ...defaults })
		},
	}
	settings.set(session, result)
	if (keys.length)
		window.addEventListener(
			'storage',
			(event) => {
				if (event.key === null || keys.includes(event.key)) store.set(read())
			},
			{ signal: session.signal },
		)
	return result
}

// No raw arguments, system prompts or reasoning in the main transcript.
// A round number may repeat after a segment reset. Only associate actions
// when unambiguous. The execution log always retains their original order.
export type Phase = {
	round: number
	text: string
	model: string | undefined
	duration: number | undefined
	usage: ModelStep['usage']
	tools: string[]
	calls: Pick<Action, 'tool' | 'success' | 'duration_ms' | 'result'>[]
}

export function phases(run: RunResult): Phase[] {
	const steps = run.steps ?? []
	const actions = run.actions ?? []
	const grouped = new Map<number, Phase | null>()
	const items: Phase[] = []
	for (const [i, step] of steps.entries()) {
		const round = step.round ?? i + 1
		const text = step.text?.trim() ?? ''
		const duplicate = i === steps.length - 1 && (text === run.reply?.trim() || text === run.question?.trim())
		const tools = (step.tool_calls ?? []).flatMap((call) => (call.function?.name ? [call.function.name] : []))
		const item: Phase = {
			round,
			tools,
			text: duplicate ? '' : text,
			model: step.model ?? run.model,
			duration: step.duration_ms,
			usage: step.usage,
			calls: [],
		}
		grouped.set(round, grouped.has(round) ? null : item)
		items.push(item)
	}
	for (const { round, tool, success, duration_ms, result } of actions) {
		const phase = round === undefined ? undefined : grouped.get(round)
		if (phase) phase.calls.push({ tool, success, duration_ms, result })
	}
	return items
}
