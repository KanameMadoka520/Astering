import { completed } from './cards'
import type { Card, Lane } from './hierarchy'

type SectionInput = { lane: Lane; cards: readonly Card[]; loaded: number }

export function sectionColumns(columns: readonly SectionInput[]) {
	return columns.map(({ lane, cards, loaded }, index) => {
		let open = 0
		for (const task of cards) if (!completed(task)) open++
		const pending =
			lane.count !== undefined && Number.isSafeInteger(lane.count) && lane.count >= loaded
				? lane.count - loaded
				: null
		return {
			id: lane.id,
			title: lane.title,
			number: String(index + 1).padStart(2, '0'),
			matches: cards.length,
			open,
			pending,
		}
	})
}

export const sectionPlot = {
	width: 352,
	height: 133,
	left: 39,
	right: 341,
	top: 12,
	bottom: 106,
}

export function sectionGeometry(columns: ReturnType<typeof sectionColumns>) {
	const { left, right, top, bottom } = sectionPlot
	const maximum = columns.reduce((max, column) => Math.max(max, column.open), 0)
	const magnitude = 10 ** Math.floor(Math.log10(Math.max(1, maximum / 4)))
	const interval = ([1, 2, 5, 10].find((step) => step * magnitude * 4 >= maximum) ?? 10) * magnitude
	const steps = Math.max(1, Math.ceil(maximum / interval))
	const scale = steps * interval
	const spacing = (right - left) / Math.max(columns.length, 1)
	const elevation = (count: number) => bottom - (count / scale) * (bottom - top)
	const axis = Array.from({ length: maximum ? steps + 1 : 1 }, (_, step) => ({
		value: step * interval,
		y: elevation(step * interval),
	}))
	const stations = columns.map((column, index) => ({
		...column,
		x: left + (index + 0.5) * spacing,
		y: elevation(column.open),
		// With no matching card and an unfinished read, leave a gap in the ridge.
		observed: column.matches > 0 || column.pending === 0,
	}))
	const faces: string[] = []
	const crests: string[] = []
	let crest: string[] = []
	let start = 0
	let end = 0
	const shoulder = Math.min(7, spacing * 0.24)
	const point = (x: number, y: number) => x.toFixed(2) + ',' + y.toFixed(2)
	function closeRidge() {
		if (!crest.length) return
		crests.push('M' + crest.join('L'))
		faces.push('M' + point(start, bottom) + 'L' + crest.join('L') + 'L' + point(end, bottom) + 'Z')
		crest = []
	}
	for (const station of stations) {
		if (!station.observed) {
			closeRidge()
			continue
		}
		if (!crest.length) start = station.x - shoulder
		end = station.x + shoulder
		crest.push(point(station.x - shoulder, station.y), point(end, station.y))
	}
	closeRidge()
	return { stations, axis, spacing, face: faces.join(''), crest: crests.join('') }
}
