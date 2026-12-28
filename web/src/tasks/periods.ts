import type { Task, TaskRoutine } from '@sdk/types.gen'

// One wakeup per active view, regardless of how many cards it contains.
// A suspended tab may cross multiple boundaries. Ask the server for the
// current period once the user returns, never synthesize dates locally.
export function onNextPeriod(groups: (readonly Task[] | null | undefined)[], refresh: () => void) {
	const now = Date.now()
	let deadline = Infinity
	for (const tasks of groups) {
		for (const task of tasks ?? []) {
			const period = task.routine
			if (!period?.enabled || !period.next_reset_at) continue
			const end = Date.parse(period.next_reset_at)
			// Ignore stale responses if the local clock is ahead. Writes always
			// carry the original period and revision and are checked by the server.
			if (end > now && end < deadline) deadline = end
		}
	}
	if (!Number.isFinite(deadline)) return
	let timer: ReturnType<typeof setTimeout>
	function wake() {
		clearTimeout(timer)
		if (document.hidden) return
		const delay = deadline + 500 - Date.now()
		if (delay > 0) timer = setTimeout(wake, Math.min(delay, 2_147_480_000))
		else {
			stop()
			refresh()
		}
	}
	function stop() {
		clearTimeout(timer)
		document.removeEventListener('visibilitychange', wake)
	}
	document.addEventListener('visibilitychange', wake)
	wake()
	return stop
}

export function sameProgress(a: TaskRoutine | undefined, b: TaskRoutine) {
	return (
		!!a &&
		a.date === b.date &&
		a.revision === b.revision &&
		a.current_amount === b.current_amount &&
		a.completed_at === b.completed_at
	)
}
