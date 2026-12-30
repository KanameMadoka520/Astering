import { writable, type Readable } from 'svelte/store'
import type { RunResult, ModelStep, Action } from '@sdk/types.gen'
import type { Session } from '../core/session'
import { cloudValue, saveCloud, seedCloud, watchCloud } from '../core/cloudPreferences'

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

function fields(value: unknown): Partial<Display> {
	const result: Partial<Display> = {}
	if (!value || typeof value !== 'object' || Array.isArray(value)) return result
	for (const key of Object.keys(defaults) as Option[]) {
		const item = (value as Record<string, unknown>)[key]
		if (typeof item === 'boolean') result[key] = item
	}
	return result
}

export function parseDisplay(raw: string | null): Display {
	try {
		return { ...defaults, ...fields(JSON.parse(raw ?? 'null')) }
	} catch {
		return { ...defaults }
	}
}

function legacyDisplay(id: number) {
	for (const url of ['/api/v2', location.origin + '/api/v2']) {
		try {
			const raw = localStorage.getItem(displayKey(url, id))
			if (!raw) continue
			const saved = fields(JSON.parse(raw))
			if (Object.keys(saved).length) return saved
		} catch {
			/* Private windows may disallow storage. */
		}
	}
}

const settings = new WeakMap<Session, Board>()
const cloudKey = 'arona.display'

export function display(session: Session): Board {
	const previous = settings.get(session)
	if (previous) return previous
	const id = session.user?.id
	const enabled = !session.signal.aborted && !session.guest && id && Number.isSafeInteger(id) && id > 0
	if (enabled && cloudValue(session, cloudKey) === undefined) {
		const saved = legacyDisplay(id)
		if (saved) seedCloud(session, cloudKey, saved)
	}
	const store = writable<Display>({ ...defaults, ...fields(enabled && cloudValue(session, cloudKey)) })
	if (enabled) {
		const stop = watchCloud(session, cloudKey, (value) => store.set({ ...defaults, ...fields(value) }))
		session.signal.addEventListener('abort', stop, { once: true })
	}
	const result: Board = {
		subscribe: store.subscribe,
		set(field, value) {
			if (session.signal.aborted) return
			if (enabled) saveCloud(session, cloudKey, { [field]: value })
			else store.update((state) => ({ ...state, [field]: value }))
		},
		reset() {
			if (session.signal.aborted) return
			// Persist the reset so another device cannot reseed old local choices.
			if (enabled) saveCloud(session, cloudKey, { ...defaults })
			else store.set({ ...defaults })
		},
	}
	settings.set(session, result)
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
