type Update = (intersecting: boolean) => void

const tracks = new WeakMap<HTMLElement, { observer: IntersectionObserver; updates: Map<Element, Update> }>()

export function observeLane(lane: HTMLElement, update: Update) {
	const root = lane.parentElement
	if (!root || typeof IntersectionObserver === 'undefined') {
		update(true)
		return
	}
	let track = tracks.get(root)
	if (!track) {
		const updates = new Map<Element, Update>()
		const observer = new IntersectionObserver(
			(entries) => {
				// A fast swipe can queue both an exit and an entry for the same lane.
				const last = new Map(entries.map(({ target, isIntersecting }) => [target, isIntersecting]))
				for (const [target, intersecting] of last) updates.get(target)?.(intersecting)
			},
			{ root, rootMargin: window.innerWidth <= 560 ? '0px -24px' : '0px 180px' },
		)
		track = { observer, updates }
		tracks.set(root, track)
	}
	const { observer, updates } = track
	updates.set(lane, update)
	observer.observe(lane)
	return () => {
		observer.unobserve(lane)
		updates.delete(lane)
		if (updates.size) return
		observer.disconnect()
		tracks.delete(root)
	}
}
