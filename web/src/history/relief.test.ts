import { describe, expect, it } from 'vitest'
import { filters, windowOf } from './dates'
import { dayIndex, eventDate, projectSpans, reliefDays, reliefProjects, track } from './relief'

const zone = 'Asia/Shanghai'
const criteria = filters(new URLSearchParams('year=2024&view=terrain'), 2024)

describe('history relief', () => {
	it('plots annual totals in the chosen month even when a day or page filters project records', () => {
		const response = {
			criteria: { ...criteria, day: '2024-02-29', page: 2 },
			timeline: {
				days: {
					'2024-01-31': { scheduled_projects: 2 },
					'2024-02-02': { scheduled_projects: 1 },
					'2024-02-04': { scheduled_projects: 3 },
					'2024-02-29': { deadlines: 4, deadline_projects: 1 },
				},
				items: [{ id: 8, title: 'Ridge survey' }],
			},
		}
		const days = reliefDays(response, 2)
		expect(days).toHaveLength(29)
		expect(days.at(-1)).toMatchObject({ date: '2024-02-29', count: 0, due: 4 })
		expect(track(days, 'count', 114, 22).match(/M/g)).toHaveLength(2)
		expect(track(days, 'due', 156, 13).match(/M/g)).toHaveLength(1)
		expect(dayIndex(days, response.criteria.day)).toBe(28)
		expect(reliefProjects(response)).toEqual([{ id: 8, title: 'Ridge survey' }])
	})

	it('uses only explicit ranges and deadline points in the project overlay', () => {
		const view = windowOf(2024, 2)
		const deadlineOnly = {
			start_date: '2024-01-22',
			end_date: '2024-02-10',
			deadline_days: [
				{ date: '2024-02-29', count: 1 },
				{ date: '2024-03-01', count: 1 },
			],
		}
		expect(projectSpans(deadlineOnly, view)).toEqual({
			scheduled: [],
			elapsed: [],
			due: [view.left('2024-02-29')],
		})
		const ranges = projectSpans(
			{ ...deadlineOnly, scheduled_spans: [{ start: '2024-01-22', end: '2024-02-03' }] },
			view,
		)
		expect(ranges.scheduled.map(({ start, end }) => [start, end])).toEqual([['2024-02-01', '2024-02-03']])
		expect(ranges.elapsed).toEqual([])
	})

	it('puts milestones in the account day without manufacturing a date for historical unknowns', () => {
		const item = { occurred_at: '2024-02-28T16:30:00Z' }
		expect(eventDate(item, zone)).toBe('2024-02-29')
		expect(eventDate(item, 'America/New_York')).toBe('2024-02-28')
		expect(
			eventDate({ occurred_at: '0001-01-01T00:00:00Z', created: item.occurred_at }, zone),
		).toBeUndefined()
	})
})
