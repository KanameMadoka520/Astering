type Lane = { getBoundingClientRect(): Pick<DOMRect, 'left' | 'right'> }
type Track = Pick<HTMLElement, 'scrollLeft' | 'scrollWidth' | 'clientWidth'> &
	Lane & { children: ArrayLike<Lane> }

export function scrolledStation(track: Track, position: number, rtl: boolean): number {
	const { children: items, scrollWidth, clientWidth, scrollLeft } = track
	const offset = rtl ? -scrollLeft : scrollLeft
	if (scrollWidth > clientWidth + 2 && offset + clientWidth >= scrollWidth - 2) return items.length - 1

	const box = track.getBoundingClientRect()
	const edge = rtl ? box.right : box.left
	function afterEdge(item: Lane) {
		const { left, right } = item.getBoundingClientRect()
		const center = (left + right) / 2
		return rtl ? center < edge : center > edge
	}

	// Centers remain ordered even when lanes fold. Start around the active
	// lane to avoid searching the full range on nearby scrolls.
	let low = 0
	let high = items.length
	if (position >= 0 && position < high) {
		if (!afterEdge(items[position])) low = position + 1
		else if (position === 0 || !afterEdge(items[position - 1])) return position
		else high = position - 1
	}
	while (low < high) {
		const mid = Math.floor((low + high) / 2)
		if (afterEdge(items[mid])) high = mid
		else low = mid + 1
	}
	return low
}
