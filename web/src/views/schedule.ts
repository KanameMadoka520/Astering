import type { Task } from '../board/types'

const DAY = 86400000
export const EMPTY = '0001-01-01T00:00:00Z'
export const dateKeys = ['start_date', 'end_date', 'due_date'] as const
export type DateKey = (typeof dateKeys)[number]
export type Draft = Record<DateKey, string>
export const tick = (day: string) => Date.parse(day + 'T00:00:00Z') / DAY
export const dateShift = (day: string, n: number) =>
	new Date((tick(day) + n) * DAY).toISOString().slice(0, 10)
export function isDay(day: string) {
	return (
		/^\d{4}-\d{2}-\d{2}$/.test(day) &&
		day >= '1970-01-01' &&
		day <= '9998-12-31' &&
		Number.isFinite(tick(day)) &&
		dateShift(day, 0) === day
	)
}
export function lastAllDayDate(end?: string) {
	return end && isDay(end) ? dateShift(end, -1) : undefined
}
export function epoch(value?: string) {
	if (!value || value.startsWith('0001-01-01')) return undefined
	const stamp = Date.parse(value)
	return Number.isFinite(stamp) ? stamp : undefined
}

/** Wall times may have zero or two UTC matches at a clock transition.
 * Editing an ambiguous interval must never silently shift a user's schedule. */
export function zoned(zone: string) {
	const fmt = new Intl.DateTimeFormat('en', {
		timeZone: zone,
		year: 'numeric',
		month: '2-digit',
		day: '2-digit',
		hour: '2-digit',
		minute: '2-digit',
		second: '2-digit',
		hourCycle: 'h23',
	})
	function wall(time: number) {
		const parts = Object.fromEntries(fmt.formatToParts(time).map((p) => [p.type, p.value]))
		return (
			parts.year +
			'-' +
			parts.month +
			'-' +
			parts.day +
			'T' +
			parts.hour +
			':' +
			parts.minute +
			':' +
			parts.second
		)
	}
	function local(value?: string) {
		const stamp = epoch(value)
		return stamp === undefined ? '' : wall(stamp)
	}
	function instants(text: string) {
		const full = text.length === 16 ? text + ':00' : text
		if (!isDay(full.slice(0, 10)) || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/.test(full)) return []
		const rough = Date.parse(full + 'Z')
		if (!Number.isFinite(rough)) return []
		const offsets = new Set([rough - DAY, rough, rough + DAY].map((t) => Date.parse(wall(t) + 'Z') - t))
		return [...offsets]
			.map((offset) => rough - offset)
			.filter((t) => wall(t) === full)
			.sort((a, b) => a - b)
			.map((t) => new Date(t).toISOString())
	}
	function utc(text: string) {
		if (!text) return EMPTY
		const candidates = instants(text)
		if (candidates.length === 1) return candidates[0]
	}
	function draft(task?: Task): Draft {
		return {
			start_date: task?.all_day ? (task.all_day_start ?? '') : local(task?.start_date),
			end_date: task?.all_day ? (lastAllDayDate(task.all_day_end) ?? '') : local(task?.end_date),
			due_date: local(task?.due_date),
		}
	}
	function changes(input: Draft, task?: Task) {
		const before = draft(task)
		const out: Partial<Task> = {}
		if (task?.all_day) {
			if (!isDay(input.start_date) || !isDay(input.end_date) || input.start_date > input.end_date) return
			if (input.start_date !== before.start_date) out.all_day_start = input.start_date
			if (input.end_date !== before.end_date) out.all_day_end = dateShift(input.end_date, 1)
		}
		for (const key of dateKeys) {
			if (task?.all_day && key !== 'due_date') continue
			const value = input[key]
			if ((value.length === 16 ? value + ':00' : value) === before[key]) continue
			const iso = utc(value)
			if (!iso) return
			out[key] = iso
		}
		const start = epoch(out.start_date ?? task?.start_date),
			end = epoch(out.end_date ?? task?.end_date)
		if (start !== undefined && end !== undefined && end < start) return
		return out
	}
	function slide(task: Task, offset: number, mode: 'all' | DateKey) {
		if (!offset) return
		const input = draft(task)
		for (const k of dateKeys) {
			if (!input[k] || (k !== mode && mode !== 'all')) continue
			if (mode === 'all' && k === 'due_date' && input.start_date && input.end_date) continue
			input[k] = dateShift(input[k].slice(0, 10), offset) + input[k].slice(10)
		}
		return changes(input, task)
	}
	return { zone, draft, utc, local, instants, changes, slide }
}
export type Clock = ReturnType<typeof zoned>

export function geometry(task: Task, clock: Clock, from: string, to: string) {
	const first = tick(from),
		size = tick(to) - first + 1
	const date = (v?: string) => clock.local(v).slice(0, 10)
	const start = task.all_day ? task.all_day_start : date(task.start_date)
	const end = (task.all_day && lastAllDayDate(task.all_day_end)) || date(task.end_date)
	const due = date(task.due_date)
	const left = (day?: string) => (day && isDay(day) ? tick(day) - first : undefined)
	const point = (day?: string) => {
		const at = left(day)
		return at !== undefined && at >= 0 && at < size ? (100 * (at + 0.5)) / size : undefined
	}
	const a = left(start),
		b = left(end || due)
	const bar =
		a !== undefined && b !== undefined && a <= b && a < size && b >= 0
			? {
					left: (100 * Math.max(0, a)) / size,
					width: (100 * (Math.min(size - 1, b) - Math.max(0, a) + 1)) / size,
					clippedLeft: a < 0,
					clippedRight: b >= size,
				}
			: undefined
	return { start, end, due, bar, deadline: point(due), begin: point(start), finish: point(end) }
}

export function axis(from: string, to: string) {
	const length = tick(to) - tick(from) + 1
	const stride = Math.max(1, Math.ceil(length / 128))
	const columns = Array.from({ length: Math.ceil(length / stride) }, (_, i) => {
		const date = dateShift(from, i * stride)
		const weekday = (tick(date) + 3) % 7
		return {
			date,
			at: (100 * i * stride) / length,
			width: (100 * Math.min(stride, length - i * stride)) / length,
			weekday,
		}
	})
	return { length, stride, columns }
}

export function monthBands(from: string, length: number, width: number) {
	// Drop month labels before very wide date ranges make them unreadable.
	if ((28 * width) / length < 48) return []
	const first = tick(from)
	const month = new Date(from.slice(0, 7) + '-01T00:00:00Z')
	const bands = []
	while (month.getTime() / DAY < first + length) {
		const start = new Date(month)
		const left = Math.max(0, month.getTime() / DAY - first)
		month.setUTCMonth(month.getUTCMonth() + 1)
		const end = Math.min(length, month.getTime() / DAY - first)
		bands.push({ start, left: (100 * left) / length, width: (100 * (end - left)) / length })
	}
	return bands
}
