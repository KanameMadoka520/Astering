import { calendarTimeLabel, resolveCalendarWallTime, type CalendarDay } from './calendar'
import type { Lang } from '../board/types'

export const dayMinutes = (day: CalendarDay) => (Date.parse(day.end_at) - Date.parse(day.start_at)) / 60000

// Slot labels depend on civil day boundaries and the account timezone,
// never on zoom, column width, task updates or the selected heading.
export function hourTicks(day: CalendarDay, zone: string, lang: Lang) {
	const minutes = dayMinutes(day)
	const start = Date.parse(day.start_at)
	const regular = minutes === 1440 && calendarTimeLabel(new Date(start), zone, lang) === '00:00'
	return Array.from({ length: Math.ceil(minutes / 60) }, (_, hour) => {
		const minute = hour * 60
		if (regular) {
			const time = String(hour).padStart(2, '0') + ':00'
			return { minute, time, spoken: time, offset: '' }
		}
		const instant = new Date(start + minute * 60000)
		const time = calendarTimeLabel(instant, zone, lang)
		const spoken = calendarTimeLabel(instant, zone, lang, false, true)
		return { minute, time, spoken, offset: spoken.replace(time, '').trim() }
	})
}

// Only a navigation target may anchor to the first occurrence of a repeated
// local time. Creating or editing a task still needs an explicit offset.
export function focusMinute(day: CalendarDay, target: string, zone: string) {
	const requested = resolveCalendarWallTime(target, zone)
	const instant =
		requested.kind === 'valid'
			? requested.instant
			: requested.kind === 'ambiguous'
				? requested.instants[0]
				: undefined
	if (!instant) return
	const minutes = (Date.parse(instant) - Date.parse(day.start_at)) / 60000
	return minutes >= 0 && minutes < dayMinutes(day) ? minutes : undefined
}

// Kept by a mounted calendar, never shared across sessions or persisted.
export class TimelinePositions {
	// Loading a new window unmounts the timeline. Mark Today as handled only
	// after the new grid has actually scrolled to the requested instant.
	focusedToday = 0
	private positions = new Map<string, { minutes: number; columns: number }>()
	save(key: string, minutes: number, columns: number) {
		this.positions.delete(key)
		this.positions.set(key, { minutes, columns })
		if (this.positions.size > 16) this.positions.delete(this.positions.keys().next().value!)
	}
	get(key: string) {
		return this.positions.get(key)
	}
}

// Keep saved positions in chronological column coordinates. An RTL
// scrollport starts at zero on the right and scrolls toward negative offsets.
export function timelineInlineOffset(scrollLeft: number, maxOffset: number, rtl: boolean) {
	return Math.max(0, Math.min(maxOffset, rtl ? -scrollLeft : scrollLeft))
}

export function timelineColumnOffset(
	column: number,
	columnWidth: number,
	viewportWidth: number,
	gutter: number,
) {
	return Math.max(0, column * columnWidth - Math.max(0, viewportWidth - gutter - columnWidth) / 2)
}

// The three-day view uses all three columns on a narrow phone. When text
// is enlarged we allow panning instead of shrinking the type or time labels.
export function trackWidths(width: number, days: number, compact: boolean, rem: number) {
	const gutter = Math.ceil(Math.max(width < 550 ? 50 : 60, 3 * rem))
	const floor = Math.ceil((days === 3 ? 5 : compact ? 6.8 : 7.5) * rem)
	const visible = Math.max(1, Math.min(days, Math.floor((width - gutter) / floor)))
	const col = Math.max(floor, Math.floor((width - gutter) / visible))
	const columns = Math.max(1, Math.min(5, Math.floor(col / (7.1 * rem))))
	return { gutter, col, columns }
}

// Layout uses elapsed minutes. Only text line budgets use pixels. A day
// containing an offset change can require extra lines for the two offsets.
export function labelBudget(lane: number, rem: number, shifted: boolean, compact: boolean, ranges: boolean) {
	const narrow = lane < 6.6 * rem
	const clockLines = shifted ? (narrow && ranges ? 4 : lane < 14 * rem ? 2 : 1) : narrow ? 2 : 1
	const row = compact && lane >= 14 * rem && !shifted
	const min = row
		? Math.max(32, Math.ceil(1.125 * rem) + 10)
		: Math.max(
				compact ? 46 : 50,
				!compact && lane < 10.5 * rem ? Math.ceil(3.25 * rem) + 8 : 0,
				Math.ceil((1.125 + clockLines) * rem) + 12,
			)
	return { min, clockLines, row }
}

export function selectionRange(start: number, cursor: number, dayLength: number) {
	const from = Math.min(start, cursor)
	return { from, to: Math.min(dayLength, Math.max(start, cursor) + (start === cursor ? 30 : 15)) }
}

// Prefer a whole first hour if centring the target would leave only a few
// pixels of the preceding label under the sticky heading.
export function zoomScroll(minute: number, px: number, available: number, rem: number) {
	const center = minute * px - available / 2
	const hour = Math.round(center / (60 * px)) * 60 * px
	const snap = Math.min(rem, available * 0.12)
	return Math.max(0, Math.abs(hour - center) <= snap ? hour : center)
}

type Block = { visualTopMinutes: number; visualDurationMinutes: number }
type Column = {
	layout: { events: readonly Block[]; overflow: readonly Block[] }
	budget: { min: number }
}

// Only used for a new window without a requested time or a saved scroll.
// Check the rendered card geometry, including the single button replacing
// a dense group. Day headings and all-day events never scroll out of sight.
export function initialTimelineScroll(
	visible: readonly Column[],
	minutes: number,
	px: number,
	height: number,
	dayLength: number,
) {
	const max = Math.max(0, dayLength * px - height)
	const top = Math.min(max, Math.max(0, minutes * px))
	if (height <= 0 || !max) return top
	let nearest = top
	let shift = Infinity
	for (const { layout, budget } of visible) {
		for (const blocks of [layout.events, layout.overflow]) {
			for (const block of blocks) {
				const start = block.visualTopMinutes * px
				const size = block.visualDurationMinutes * px - 2
				const overlap = Math.min(top + height, start + size) - Math.max(top, start)
				if (overlap >= Math.min(size, budget.min - 2, height)) return top
				const offset = start < top ? start - top : start + Math.min(size, height) - (top + height)
				if (Math.abs(offset) < shift) {
					shift = Math.abs(offset)
					nearest = start
				}
			}
		}
	}
	if (!Number.isFinite(shift)) return top
	// Leave context above the card, and keep the hour label clear of the header.
	const hour = 60 * px
	const aligned = Math.max(0, Math.ceil(nearest / hour - 1) * hour)
	const padding = Math.max(0, height - 76)
	return Math.min(max, Math.max(aligned, nearest - padding))
}
