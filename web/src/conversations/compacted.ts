import type { ChatTurn, Operation } from '@sdk/types.gen'

// Same categories as the public receipt projection in runs/history.rs. Do
// not infer completion from an assistant's message, even when it is a
// previous summary or a successful reply after a failed action.
function outcome(op: Operation) {
	if (op.error_code === 'WRITE_UNCERTAIN' || op.error_code === 'UNKNOWN_RESULT') return 'uncertain'
	if (op.status === 'succeeded' && !op.error_code) return 'succeeded'
	if (op.status === 'failed' || op.status === 'rejected') return op.status
	return 'uncertain'
}

export function evidence(turns?: ChatTurn[] | null, through = 0) {
	if (!turns || !Number.isSafeInteger(through) || through < 1 || through > turns.length) return
	const counts = {
		succeeded: 0,
		failed: 0,
		rejected: 0,
		uncertain: 0,
		incomplete: 0,
		pending: 0,
		failedCalls: 0,
		unfinishedChildren: 0,
		latest: 0,
	}
	for (let i = 0; i < through; i++) {
		const turn = turns[i]
		if (turn.status !== 'completed') {
			counts.incomplete++
			counts.latest = i + 1
		}
		for (const op of turn.result?.operations ?? []) {
			const key = outcome(op)
			counts[key]++
			if (key !== 'succeeded') counts.latest = i + 1
		}
		for (const call of turn.result?.actions ?? [])
			if (!call.success) {
				counts.failedCalls++
				counts.latest = i + 1
			}
		for (const agent of turn.result?.subagents ?? [])
			if (agent.status !== 'completed') {
				counts.unfinishedChildren++
				counts.latest = i + 1
			}
		for (const item of turn.steering ?? [])
			if (item.status !== 'applied') {
				counts.pending++
				counts.latest = i + 1
			}
	}
	return counts
}
