// Ported from .81 frontend/src/helpers/navigation/trace.ts. Keep the report format stable.
import type { NavigationResult } from '@sdk/types.gen'
type VoiceMode = 'single' | 'manual' | 'continuous'

export type TraceStage = 'matching' | 'local' | 'assistant' | 'opening'
type TraceSource = 'typed' | 'balanced' | 'clear' | 'personal'
type TracePath = 'direct' | 'shortcut' | 'local' | 'assistant' | 'selection'
export type TraceResult =
	| 'done'
	| 'choose'
	| 'miss'
	| 'unsafe'
	| 'incomplete'
	| 'ambiguous'
	| 'expired'
	| 'profile'
	| 'network'
	| 'microphone'
	| 'recognition'
	| 'silent'
	| 'cancelled'
	| 'review'
	| 'forbidden'
	| 'busy'
export type VoiceTrace = {
	source: TraceSource
	mode: VoiceMode
	path: TracePath
	outcome: TraceResult
	reason?: NavigationResult['reason']
	choices?: number
	preview?: boolean
	firstMs?: number
	pauseMs?: number
	asrMs?: number
	intentMs?: number
	resolveMs?: number
	routeMs?: number
	responseMs?: number
}

// An allowlist, not the contents of an exception or an API body. Tokens,
// free text, resource names, timestamps, routes and IDs cannot enter a trace.
export function outcome(problem?: string): TraceResult {
	switch (problem) {
		case 'blocked':
			return 'unsafe'
		case 'invalidDate':
		case 'noReference':
		case 'noteEdge':
		case 'edge':
		case 'column':
		case 'tableEdge':
		case 'noMatch':
		case 'noAccess':
		case 'noPrevious':
		case 'segmentUnavailable':
		case 'noteRequired':
			return 'miss'
		case 'pick':
		case 'clarify':
		case 'restate':
		case 'unrecognized':
			return 'ambiguous'
		case 'timedOut':
			return 'expired'
		case 'profile':
		case 'sourceChanged':
		case 'connection':
			return 'profile'
		case 'authentication':
			return 'forbidden'
		case 'permission':
		case 'inUse':
		case 'no-device':
		case 'device':
		case 'denied':
		case 'unavailable':
		case 'unsupported':
		case 'interrupted':
			return 'microphone'
		case 'transcription':
		case 'provider':
		case 'buffer_full':
			return 'recognition'
		case 'limit':
			return 'review'
		case 'busy':
		case 'cancelled':
		case 'silent':
			return problem
		case 'quiet':
			return 'silent'
		case 'overloaded':
			return 'recognition'
		default:
			return 'network'
	}
}

function ms(value: number) {
	return Math.max(0, Math.round(value))
}

export class CommandTrace {
	private data: Omit<VoiceTrace, 'outcome' | 'choices'>
	private voiced?: number
	private committed?: number
	private submitted?: number
	private changed?: number
	private phase?: TraceStage

	constructor(source: TraceSource, mode: VoiceMode) {
		this.data = { source, mode, path: 'direct' }
	}

	speaking(now: number) {
		this.voiced ??= now
	}

	caption(now: number) {
		if (this.voiced !== undefined) this.data.firstMs ??= ms(now - this.voiced)
	}

	commit(now: number, pause: number) {
		this.committed = now
		this.data.pauseMs = ms(pause * 1000)
	}

	submit(now: number) {
		this.submitted = now
		if (this.committed !== undefined) this.data.asrMs = ms(now - this.committed)
	}

	mark(phase: TraceStage | undefined, now: number) {
		if (this.changed !== undefined) {
			const duration = ms(now - this.changed)
			if (this.phase === 'matching') this.data.resolveMs = (this.data.resolveMs ?? 0) + duration
			if (this.phase === 'opening') this.data.routeMs = (this.data.routeMs ?? 0) + duration
			if (this.phase === 'assistant' || this.phase === 'local') {
				this.data.intentMs = (this.data.intentMs ?? 0) + duration
			}
		}
		if (phase === 'assistant' || phase === 'local') this.data.path = phase
		this.phase = phase
		this.changed = now
	}

	via(path: 'selection' | 'shortcut') {
		this.data.path = path
	}

	diagnose(reason: NavigationResult['reason'], preview: boolean) {
		if (
			reason === 'context' ||
			reason === 'ungrounded' ||
			reason === 'uncertain' ||
			reason === 'invalid' ||
			reason === 'scope'
		) {
			this.data.reason = reason
		}
		if (preview) this.data.preview = true
	}

	finish(outcome: TraceResult, now: number, choices?: number): VoiceTrace {
		this.mark(undefined, now)
		if (this.submitted !== undefined) {
			this.data.responseMs = (this.data.pauseMs ?? 0) + (this.data.asrMs ?? 0) + ms(now - this.submitted)
		}
		return {
			...this.data,
			outcome,
			...(choices ? { choices } : {}),
		}
	}
}
