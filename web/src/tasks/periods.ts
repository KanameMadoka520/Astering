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

export function simpleDaily(routine: TaskRoutine, draftReset?: string) {
	const midnight = draftReset === undefined
		? (routine.reset_hour ?? 0) === 0 && (routine.reset_minute ?? 0) === 0
		: draftReset === '00:00'
	return (routine.period ?? 'daily') === 'daily' && midnight && (routine.target ?? 1) === 1 && !routine.unit
}

export function recordedAt(lang: string, value?: string | null, zone?: string) {
	if (!value || value.startsWith('0001-01-01')) return ''
	const instant = Date.parse(value)
	if (!Number.isFinite(instant)) return ''
	try {
		return new Intl.DateTimeFormat(lang, {
			hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: zone || 'UTC',
		}).format(instant)
	} catch {
		return ''
	}
}

export function recordedBy(zh: boolean, user: number | undefined, id?: number) {
	if (!id || !Number.isSafeInteger(id)) return zh ? '记录人未知' : 'Unknown recorder'
	if (id === user) return zh ? '由你打卡' : 'By you'
	if (id < 0) return zh ? '由分享链接打卡' : 'From a shared link'
	return zh ? '记录账号 #' + id : 'By account #' + id
}
