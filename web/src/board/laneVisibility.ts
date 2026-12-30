type Update = (intersecting: boolean, keep?: boolean) => void

const tracks = new WeakMap<
	HTMLElement,
	{
		observer: IntersectionObserver
		updates: Map<Element, Update>
		forget: (lane: HTMLElement) => void
	}
>()

export function observeLane(lane: HTMLElement, update: Update) {
	const root = lane.parentElement
	if (!root || typeof IntersectionObserver === 'undefined') {
		update(true)
		return
	}
	let track = tracks.get(root)
	if (!track) {
		const updates = new Map<Element, Update>()
		// Moving back to the last illustrated column should not recreate
		// its images. Keep at most one such column, with no speculative reads.
		let recent: Element | undefined
		const observer = new IntersectionObserver(
			(entries) => {
				// A fast swipe can queue both an exit and an entry for the same lane.
				const last = new Map(entries.map(({ target, isIntersecting }) => [target, isIntersecting]))
				const previous = recent
				if (recent && last.has(recent)) recent = undefined
				for (const [target, intersecting] of last) {
					if (!intersecting && updates.has(target) && target.querySelector('.cover img')) recent = target
				}
				if (previous && previous !== recent && !last.has(previous)) last.set(previous, false)
				for (const [target, intersecting] of last) {
					const update = updates.get(target)
					if (!update) continue
					if (target === recent) update(false, true)
					else update(intersecting)
				}
			},
			{ root, rootMargin: window.innerWidth <= 560 ? '0px -24px' : '0px 180px' },
		)
		track = {
			observer,
			updates,
			forget: (lane) => {
				if (lane === recent) recent = undefined
			},
		}
		tracks.set(root, track)
	}
	const { observer, updates, forget } = track
	updates.set(lane, update)
	observer.observe(lane)
	return () => {
		observer.unobserve(lane)
		updates.delete(lane)
		forget(lane)
		if (updates.size) return
		observer.disconnect()
		tracks.delete(root)
	}
}
