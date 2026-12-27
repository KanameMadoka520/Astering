import type { Free, Publication, VisibleSlot } from './model'

// .81 public schedules use UTC+08:00, independent of the visitor's calendar.
// The chart is a distribution only. Selection and text use the original intervals.
const hour = 3_600_000,
	day = 24 * hour,
	offset = 8 * hour
const length = 96,
	step = day / length
const midnight = (stamp: number) => Math.floor((stamp + offset) / day) * day - offset
export type PublicDay = {
	start: number
	activities: number
	hours: number
	deadlines: number
	busyPath: string
	freePath: string
	duePath: string
}

function span(row: Free | VisibleSlot) {
	const start = Date.parse(row.start)
	const due = 'kind' in row && row.kind === 'deadline'
	return { start, due, end: due ? start + 1 : Date.parse(row.end) }
}

export function during<T extends Free | VisibleSlot>(rows: T[], selected?: PublicDay) {
	if (!selected) return rows
	const from = selected.start
	return rows.filter((row) => {
		const { start, end } = span(row)
		return start < from + day && end > from
	})
}

function path(bins: Uint8Array, y: number) {
	let result = ''
	for (let i = 0; i < length;) {
		if (!bins[i]) {
			i++
			continue
		}
		const start = i
		while (bins[i]) i++
		result += 'M' + start + ' ' + y + 'H' + i
	}
	return result
}
export function timetable(page: Publication): PublicDay[] {
	if (page.custom_layout || (!page.events.length && !page.free.length)) return []
	const start = midnight(Date.parse(page.generated_at)),
		until = Date.parse(page.until)
	const days = (until - start) / day
	if (!Number.isInteger(days) || days < 1 || days > 31) return []
	const rows = Array.from({ length: days }, (_, i) => ({
		start: start + i * day,
		activities: 0,
		hours: 0,
		deadlines: 0,
		busy: new Uint8Array(length),
		free: new Uint8Array(length),
		due: new Uint8Array(length),
	}))
	function add(item: VisibleSlot | Free, free: boolean) {
		const { start: from, end, due } = span(item)
		const first = Math.max(Math.floor((from - start) / day), 0)
		const last = Math.min(Math.ceil((end - start) / day), days)
		for (let n = first; n < last; n++) {
			const row = rows[n]
			const left = Math.max(0, Math.floor((from - row.start) / step))
			const right = Math.min(length, Math.ceil((end - row.start) / step))
			if (free) {
				row.hours++
				row.free.fill(1, left, right)
			} else if (due) {
				row.deadlines++
				row.due[left] = 1
			} else {
				row.activities++
				row.busy.fill(1, left, right)
			}
		}
	}
	for (const item of page.events) add(item, false)
	for (const item of page.free) add(item, true)
	return rows.map(({ busy, free, due, ...day }) => ({
		...day,
		busyPath: path(busy, 6),
		freePath: path(free, 16),
		duePath: path(due, 1),
	}))
}
