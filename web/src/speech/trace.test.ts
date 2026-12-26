import { describe, expect, it } from 'vitest'

import { CommandTrace, outcome } from './trace'

describe('anonymous per-tab voice measurements', () => {
	it('separates speech, endpoint, recognition, interpretation and page navigation', () => {
		const trace = new CommandTrace('clear', 'continuous')
		trace.speaking(100)
		trace.caption(210)
		trace.caption(330)
		trace.commit(1800, 0.35)
		trace.submit(1920)
		trace.mark('matching', 1920)
		trace.mark('assistant', 1930)
		trace.mark('matching', 1990)
		trace.diagnose(undefined, true)
		trace.mark('opening', 2010)
		expect(trace.finish('done', 2080)).toEqual({
			source: 'clear',
			mode: 'continuous',
			path: 'assistant',
			outcome: 'done',
			preview: true,
			firstMs: 110,
			pauseMs: 350,
			asrMs: 120,
			intentMs: 60,
			resolveMs: 30,
			routeMs: 70,
			responseMs: 630,
		})
	})
	it('never accepts arbitrary exception or provider text into the report', () => {
		const trace = new CommandTrace('typed', 'single')
		trace.submit(50)
		trace.diagnose('failed to parse private note 101' as 'context', false)
		expect(trace.finish(outcome('https://private.invalid/route'), 150)).toEqual({
			source: 'typed',
			mode: 'single',
			path: 'direct',
			outcome: 'network',
			responseMs: 100,
		})
	})
})

import { get } from 'svelte/store'
import type { Session } from '../core/session'
import { activityLog, feedback, traceFor } from './diagnostics'
it('limits diagnostics to this login and the most recent twelve attempts', () => {
	const life = new AbortController(),
		s = { signal: life.signal } as Session
	const log = activityLog(s)
	for (let i = 0; i < 30; i++) {
		const item = traceFor('once', {
			model: 'private',
			id: 'secret',
			name: 'secret',
			stream: false,
			rate: 16000,
		})
		item.submit(0)
		log.finish(item, 'choose', i + 1)
	}
	const rows = get(activityLog(s).rows)
	expect(rows).toHaveLength(12)
	expect(rows[0].choices).toBe(30)
	expect(rows.at(-1)?.choices).toBe(19)
	expect(rows[0].mode).toBe('single')
	expect(rows[0].source).toBe('personal')
	expect(feedback(rows)).not.toMatch(/secret|private/)
	expect(get(activityLog({ signal: new AbortController().signal } as Session).rows)).toEqual([])
	life.abort()
	log.finish(traceFor('manual'), 'network')
	expect(get(log.rows)).toEqual([])
})
