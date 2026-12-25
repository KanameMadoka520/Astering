import {describe, expect, it} from 'vitest'

import {CommandTrace, outcome} from './trace'

describe('anonymous per-tab voice measurements', () => {
	it('separates speech, endpoint, recognition, interpretation and page navigation', () => {
		const trace = new CommandTrace('clear', 'continuous')
		trace.speaking(100)
		trace.caption(210)
		trace.caption(330)
		trace.commit(1800, .35)
		trace.submit(1920)
		trace.mark('matching', 1920)
		trace.mark('assistant', 1930)
		trace.mark('matching', 1990)
		trace.diagnose(undefined, true)
		trace.mark('opening', 2010)
		expect(trace.finish('done', 2080)).toEqual({
			source: 'clear', mode: 'continuous', path: 'assistant', outcome: 'done', preview: true,
			firstMs: 110, pauseMs: 350, asrMs: 120, intentMs: 60, resolveMs: 30, routeMs: 70, responseMs: 630,
		})
	})
	it('never accepts arbitrary exception or provider text into the report', () => {
		const trace = new CommandTrace('typed', 'single')
		trace.submit(50)
		trace.diagnose('failed to parse private note 101' as 'context', false)
		expect(trace.finish(outcome('https://private.invalid/route'), 150)).toEqual({
			source: 'typed', mode: 'single', path: 'direct', outcome: 'network', responseMs: 100,
		})
	})
})
