// Keep native scrolling. A long touch selects one eligible record, and only
// the synthetic click following that touch is consumed.
export function holdToSelect() {
	let timer: ReturnType<typeof setTimeout> | undefined
	let touch: { id: number; x: number; y: number } | undefined
	let selected: number | undefined
	function cancel() {
		clearTimeout(timer)
		touch = undefined
	}
	function start(e: PointerEvent, file: number, select?: () => boolean) {
		cancel()
		selected = undefined
		if (!select || e.pointerType !== 'touch' || !e.isPrimary || e.button !== 0) return
		touch = { id: e.pointerId, x: e.clientX, y: e.clientY }
		timer = setTimeout(() => {
			if (touch && select()) selected = file
			cancel()
		}, 460)
	}
	function move(e: PointerEvent) {
		if (touch && (touch.id !== e.pointerId || Math.hypot(touch.x - e.clientX, touch.y - e.clientY) > 9))
			cancel()
	}
	function consume(e: MouseEvent, file: number) {
		const stop = selected === file && e.detail > 0
		selected = undefined
		return stop
	}
	return { start, move, cancel, consume, active: (id: number) => !!touch || selected === id }
}
