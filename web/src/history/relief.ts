import type { ProjectHistoryItem, ProjectTimelineItem } from '@sdk/types.gen'
import { calendar, localDate, windowOf } from './dates'
import type { Cell, Response } from './dates'

export const scheduleLayers = ['scheduled', 'elapsed', 'due'] as const
export type ScheduleLayer = (typeof scheduleLayers)[number]
export type ReliefLayer = 'all' | ScheduleLayer

type ProjectPosition = { id: number; title: string }

export function reliefProjects(response: Response) {
	const projects = new Map<number, ProjectPosition>()
	if (response.timeline) {
		for (const { id, title } of response.timeline.items ?? []) {
			if (id && title) projects.set(id, { id, title })
		}
	} else {
		for (const { project_id: id, title } of response.history.items ?? []) {
			if (id && title) projects.set(id, { id, title })
		}
	}
	return [...projects.values()]
}

export function reliefDays(response: Response, month?: number) {
	const data = (response.timeline ?? response.history).days ?? {}
	return calendar(response.criteria.year, data).filter((cell) => month === undefined || month === cell.month)
}

export function dayIndex(days: Cell[], cursor?: string, today?: string) {
	const match = days.findIndex((cell) => cell.date === cursor)
	if (match >= 0) return match
	const now = days.findIndex((cell) => cell.date === today)
	if (now >= 0) return now
	return Math.max(
		0,
		days.findIndex((cell) => cell.count || cell.elapsed || cell.due),
	)
}

export function eventDate(item: ProjectHistoryItem, zone: string) {
	const stamp = Date.parse(item.occurred_at ?? '')
	return stamp > 0 ? localDate(zone, stamp) : undefined
}

export function projectSpans(item: ProjectTimelineItem | undefined, view: ReturnType<typeof windowOf>) {
	const due = (item?.deadline_days ?? []).flatMap(({ date }) => {
		const at = view.left(date)
		return at === undefined ? [] : [at]
	})
	return {
		scheduled: view.spans(item?.scheduled_spans),
		elapsed: view.spans(item?.elapsed_spans),
		due,
	}
}

// The track marks occupancy. The selected date gives the exact count.
export function track(days: Cell[], field: 'count' | 'elapsed' | 'due', base: number, height: number) {
	const step = 1000 / days.length
	const top = base - height
	return days
		.map((day, i) => {
			if (!day[field]) return ''
			const x = i * step
			if (field === 'due') return 'M' + (x + step / 2) + ',' + base + 'V' + top
			return 'M' + x + ',' + base + 'V' + top + 'H' + (x + step) + 'V' + base + 'Z'
		})
		.join('')
}
