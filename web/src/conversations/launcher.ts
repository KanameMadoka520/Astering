/** Keep the minimized panel along the trailing edge. Only explicit drags override the CSS default. */
export function movableLauncher(
	remember: (height: number | undefined) => void,
	current: () => number | undefined,
) {
	return (button: HTMLButtonElement) => {
		const stop = new AbortController()
		const options = { signal: stop.signal }
		let drag: { id: number; top: number; start: number; before?: number } | undefined
		let suppress = false
		let frame = 0
		function setWithinViewport(top: number) {
			const height = button.offsetHeight
			remember(Math.max(52, Math.min(window.innerHeight - height - 8, Math.round(top))))
		}
		function finish(cancelled = false) {
			if (!drag) return
			if (button.hasPointerCapture(drag.id)) button.releasePointerCapture(drag.id)
			if (cancelled && suppress) remember(drag.before)
			drag = undefined
			cancelAnimationFrame(frame)
			frame = 0
		}
		button.addEventListener(
			'pointerdown',
			(event) => {
				if (!event.isPrimary || event.button !== 0 || drag) return
				suppress = false
				drag = {
					id: event.pointerId,
					top: button.getBoundingClientRect().top,
					start: event.clientY,
					before: current(),
				}
				button.setPointerCapture(event.pointerId)
			},
			options,
		)
		let y = 0
		button.addEventListener(
			'pointermove',
			(event) => {
				if (!drag || event.pointerId !== drag.id) return
				y = event.clientY - drag.start
				if (!suppress && Math.abs(y) < 7) return
				suppress = true
				if (!frame)
					frame = requestAnimationFrame(() => {
						if (drag) setWithinViewport(drag.top + y)
						frame = 0
					})
			},
			options,
		)
		button.addEventListener(
			'pointerup',
			(event) => {
				if (drag?.id !== event.pointerId) return
				if (suppress) setWithinViewport(drag.top + event.clientY - drag.start)
				finish()
			},
			options,
		)
		for (const name of ['pointercancel', 'lostpointercapture'] as const)
			button.addEventListener(
				name,
				(event) => {
					if (drag?.id === event.pointerId) finish(true)
				},
				options,
			)
		button.addEventListener(
			'click',
			(event) => {
				if (suppress && event.detail) {
					event.preventDefault()
					event.stopImmediatePropagation()
				}
				suppress = false
			},
			{ ...options, capture: true },
		)
		button.addEventListener(
			'keydown',
			(event) => {
				if (event.altKey || event.ctrlKey || event.metaKey) return
				if (event.key === 'Escape' && drag) finish(true)
				else if (!drag && event.key === 'Home') remember(undefined)
				else if (!drag && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
					setWithinViewport(
						button.getBoundingClientRect().top +
							(event.key === 'ArrowDown' ? 1 : -1) * (event.shiftKey ? 64 : 16),
					)
				} else return
				event.preventDefault()
				event.stopPropagation()
			},
			options,
		)
		return () => {
			stop.abort()
			cancelAnimationFrame(frame)
		}
	}
}

/** One shell owns the fixed action bars. Do not query their layout during pointer moves or scrolling. */
const reservations = new Map<HTMLElement, number>()
export function reserveLauncher(bar: HTMLElement) {
	const root = bar.ownerDocument.documentElement.style
	function revise() {
		const gap = Math.max(0, ...reservations.values())
		if (gap) root.setProperty('--ar-footer', Math.ceil(gap + 10) + 'px')
		else root.removeProperty('--ar-footer')
	}
	// Keep root style writes outside ResizeObserver's delivery loop. A narrow
	// settings footer may wrap as editing and sync messages change.
	let frame = 0
	const observer = new ResizeObserver(([entry]) => {
		if (!entry || !bar.isConnected) return
		const height = Math.ceil(entry.borderBoxSize?.[0]?.blockSize ?? bar.offsetHeight)
		if (reservations.get(bar) === height) return
		reservations.set(bar, height)
		if (!frame)
			frame = requestAnimationFrame(() => {
				frame = 0
				if (bar.isConnected) revise()
			})
	})
	observer.observe(bar)
	return () => {
		observer.disconnect()
		cancelAnimationFrame(frame)
		if (reservations.delete(bar)) revise()
	}
}
