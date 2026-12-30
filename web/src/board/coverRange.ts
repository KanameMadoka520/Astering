import { defaultRangeExtractor, type Range } from '@tanstack/virtual-core'

// Keep a small number of just-seen covers in the live column. The image
// observer still admits only visible cards. There is no off-page Blob cache.
export function coverRange(limit: number, loaded: (index: number) => boolean) {
	const recent = new Set<number>()
	let previous: number[] = []
	return (range: Range) => {
		const indices = defaultRangeExtractor(range)
		const first = indices[0]!
		const last = indices.at(-1)!
		// During a fast scroll the virtualizer can estimate several ranges
		// before any card has painted. Don't displace real images with these.
		for (const i of indices) recent.delete(i)
		for (const i of previous) {
			if ((i < first || i > last) && i < range.count && loaded(i)) recent.add(i)
		}
		previous = indices
		while (recent.size > limit) recent.delete(recent.values().next().value!)
		return recent.size ? [...indices, ...recent].sort((a, b) => a - b) : indices
	}
}
