import { describe, expect, it } from 'vitest'
import type { ChatTurn } from '@sdk/types.gen'
import { evidence } from './compacted'

describe('compaction receipts', () => {
	const turns = [
		{
			status: 'failed',
			result: {
				reply: 'All completed',
				operations: [{ status: 'succeeded' }, { status: 'failed', error_code: 'WRITE_UNCERTAIN' }],
			},
		},
		{
			status: 'completed',
			result: { operations: [{ status: 'failed' }, { status: 'rejected' }] },
			steering: [{ status: 'pending' }, { status: 'applied' }],
		},
		{
			status: 'completed',
			result: { operations: [{ status: 'succeeded', error_code: 'unknown' }, { status: 'running' }] },
		},
	] as ChatTurn[]
	it('counts source operations within each checkpoint and directs users to the most recent unresolved turn', () => {
		expect(evidence(turns, 1)).toEqual({
			succeeded: 1,
			failed: 0,
			rejected: 0,
			uncertain: 1,
			incomplete: 1,
			pending: 0,
			failedCalls: 0,
			unfinishedChildren: 0,
			latest: 1,
		})
		expect(evidence(turns, 2)).toEqual({
			succeeded: 1,
			failed: 1,
			rejected: 1,
			uncertain: 1,
			incomplete: 1,
			pending: 1,
			failedCalls: 0,
			unfinishedChildren: 0,
			latest: 2,
		})
		expect(evidence(turns, 3)?.uncertain).toBe(3)
	})
	it('distinguishes unsuccessful tool attempts and investigations from write receipt totals', () => {
		expect(
			evidence(
				[
					{
						status: 'completed',
						result: { actions: [{ success: false }], subagents: [{ status: 'failed' }] },
					},
				] as ChatTurn[],
				1,
			),
		).toMatchObject({ failed: 0, failedCalls: 1, unfinishedChildren: 1, latest: 1 })
	})
	it('never invents evidence from an incomplete or invalid archive', () => {
		for (const value of [-1, 0, 1.5, 4, NaN]) expect(evidence(turns, value)).toBeUndefined()
		expect(evidence(null, 2)).toBeUndefined()
		expect(evidence([{ status: 'completed' }] as ChatTurn[], 1)?.latest).toBe(0)
	})
})
