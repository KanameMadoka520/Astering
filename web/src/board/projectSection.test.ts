import { describe, expect, it } from 'vitest'
import { sectionColumns, sectionGeometry, sectionPlot } from './projectSection'

describe('project terrain', () => {
	it('counts only matches, honours the current routine period and never infers unloaded task status', () => {
		const [column] = sectionColumns([
			{
				lane: { id: 8, count: 37 },
				loaded: 25,
				cards: [
					{ id: 1, title: 'Done', done: true },
					{ id: 2, title: 'Open' },
					{ id: 3, title: 'Routine', done: true, routine: { enabled: true, completed_period: false } },
					{ id: 4, title: 'Checked', routine: { enabled: true, completed_today: true } },
				],
			},
		])
		expect(column).toMatchObject({ number: '01', open: 2, matches: 4, pending: 12 })
	})

	it('keeps empty columns on the baseline but leaves gaps where no data was received', () => {
		const columns = sectionColumns(
			[0, undefined, 0, 3].map((count, i) => ({ lane: { id: i + 1, count }, loaded: 0, cards: [] })),
		)
		const drawing = sectionGeometry(columns)
		expect(drawing.stations.map((station) => station.observed)).toEqual([true, false, true, false])
		expect(drawing.axis).toEqual([{ value: 0, y: sectionPlot.bottom }])
		expect(drawing.crest.match(/M/g)).toHaveLength(2)
		expect(sectionGeometry([]).face).toBe('')
	})

	it('maps all 30 columns in sequence and scales to the actual high point of a 10,000 card board', () => {
		const counts = Array.from({ length: 30 }, (_, index) => (index < 10 ? 334 : 333))
		const input = counts.map((loaded, index) => ({
			lane: { id: index + 1, count: loaded },
			loaded,
			cards: Array.from({ length: loaded }, (_, i) => ({ id: index * 334 + i + 1, title: String(i) })),
		}))
		const { stations, axis } = sectionGeometry(sectionColumns(input))
		expect(stations.reduce((sum, station) => sum + station.open, 0)).toBe(10000)
		expect(stations.at(-1)?.number).toBe('30')
		expect(stations[0].y).toBeLessThan(stations[10].y)
		expect(axis.at(-1)?.value).toBeGreaterThanOrEqual(334)
		for (const station of stations) {
			expect(station.x).toBeGreaterThan(sectionPlot.left)
			expect(station.x).toBeLessThan(sectionPlot.right)
			expect(station.y).toBeGreaterThanOrEqual(sectionPlot.top)
		}
	})
})
