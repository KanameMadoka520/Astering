import { expect, it } from 'vitest'
import type { RunResult } from '@sdk/types.gen'
import { cache, report, measured, tokenCount } from './report'

it('preserves useful signals but excludes private text and arbitrary server strings', () => {
	const secret = 'DO_NOT_EXPOSE'
	const raw = {
		trace_id: '018cf7ac-cee6-798d-9888-000000000043',
		status: secret,
		model: secret,
		requested_model: secret,
		first_text_ms: 22,
		protocol: 'anthropic',
		stage: 'tools',
		reply: secret,
		system_prompt: secret,
		endpoint: 'https://example.test?auth=' + secret,
		error: secret,
		error_code: 'PROVIDER_HTTP_503',
		budget: { operations: 2, token_limit: secret, raw: secret },
		usage: { reported: true, input: 10, output: 12, raw: secret },
		steps: [
			{
				http_status: 503,
				raw: secret,
				reasoning: secret,
				tool_calls: [{ function: { name: secret } }],
				loaded_tools: [secret],
				request_id: secret,
				usage: { reported: true, reasoning: secret },
				stop_reason: secret,
			},
		],
		actions: [{ round: 1, result: secret, arguments: secret, tool: secret }],
		operations: [
			{ status: 'failed', error_code: secret, tool: secret, arguments: secret, external: { url: secret } },
		],
		auto_compactions: [{ summary: secret, progress: { batch: 4, error_code: secret, endpoint: secret } }],
	}
	const text = report({ run: raw as unknown as RunResult, status: 'failed' })
	expect(text).not.toContain(secret)
	const summary = JSON.parse(text).entry.metadata
	expect(summary.trace_id).toBe(raw.trace_id)
	expect(summary.error_code).toBe('PROVIDER_HTTP_503')
	expect(summary.steps[0].loaded_count).toBe(1)
	expect(summary.operations[0].error_code).toBe('OTHER')
	expect(summary.actions[0].round).toBe(1)
	expect(summary.budget.operations).toBe(2)
	expect(summary.auto_compactions[0].progress.batch).toBe(4)
	const details = report({
		failed: true,
		compact: {
			steps: raw.steps as unknown as RunResult['steps'],
			error_code: 'COMPACTION_FAILED',
			endpoint: secret,
		},
	})
	expect(details).not.toContain(secret)
	expect(JSON.parse(details).entry.metadata.error_code).toBe('COMPACTION_FAILED')
})
it('caps histories and omits invalid trace identifiers', () => {
	const steps = Array.from({ length: 1400 }, (_, i) => ({ round: i + 1 }))
	const text = report({ run: { trace_id: 'INTERNAL', steps, actions: steps } })
	const metadata = JSON.parse(text).entry.metadata
	expect(text).not.toContain('INTERNAL')
	expect(metadata.rounds).toBe(1400)
	expect(metadata.steps).toHaveLength(48)
	expect(metadata.steps[47].round).toBe(1400)
	expect(metadata.actions).toHaveLength(64)
})
it('distinguishes measured zero from unreported compaction counters', () => {
	const partial = { reported: true, input: 0, output: 0, output_reported: false }
	expect(tokenCount(partial, 'input')).toBe(0)
	expect(tokenCount(partial, 'output')).toBeUndefined()
	expect(tokenCount({ reported: false, input: 0 }, 'input')).toBeUndefined()
	const snapshot = {
		failed: true,
		compact: {
			usage: { ...partial, partial: true },
			steps: [
				{ http_status: 200, stop_reason: 'max_output_tokens', usage: partial },
				{ http_status: 0, usage: { reported: false } },
				{ http_status: 200, stop_reason: 'max_tokens', usage: { reported: true, input: 0, output: 10 } },
			],
		},
	}
	const details = JSON.parse(report(snapshot)).entry.metadata
	expect(details.usage).toEqual({ input: 0, partial: true })
	expect(details.steps[0]).toMatchObject({ http_status: 200, stop_reason: 'max_output_tokens', usage: { input: 0 } })
	expect(details.steps[1]).toEqual({})
	expect(details.steps[2].usage).toEqual({ input: 0, output: 10 })
})
it('only computes uncached tokens with actual cache data', () => {
	const usage = { reported: true, cache_reported: true, input: 200, cached: 127 }
	expect(cache(usage)).toEqual({ percentage: 63.5, uncached: 73 })
	expect(cache({ ...usage, cached: 0 })).toEqual({ percentage: 0, uncached: 200 })
	expect(cache({ ...usage, input: 100 })).toBeUndefined()
	expect(cache({ ...usage, cache_reported: false })).toBeUndefined()
	expect(cache({ ...usage, cached: undefined })).toBeUndefined()
	expect(cache({ ...usage, reported: false })).toBeUndefined()
})

it('weights only measured model rounds and distinguishes an explicit zero write', () => {
	const usage = { reported: true, cache_reported: true, input: 10, cached: 5, cache_created: 0 }
	const steps = [
		{ usage },
		{ usage: { ...usage, input: 100, cached: 83, cache_created: 7 } },
		{ usage: { reported: true, input: 4000 } },
	]
	expect(measured(steps)).toEqual({
		reads: 2,
		writes: 2,
		total: 3,
		input: 110,
		read: 88,
		written: 7,
		uncached: 22,
		rate: 80,
	})
	expect(measured([{ usage }])?.written).toBe(0)
	expect(
		measured([{ usage: { reported: true, cache_reported: true, input: 100, cached: 68 } }])?.written,
	).toBeUndefined()
	expect(measured([])).toBeUndefined()
})
