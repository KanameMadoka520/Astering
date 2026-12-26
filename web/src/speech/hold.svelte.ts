// Match the .81 hold threshold while keeping the insertion decision separate
// from microphone permissions. Release during startup cannot start a mic later.
export class Hold {
	private settle!: (keep: boolean) => void
	readonly released = new Promise<boolean>((resolve) => {
		this.settle = resolve
	})
	active = $state(true)
	discard = $state(false)
	stop?: () => void
	finish(cancel = false) {
		if (!this.active) return
		this.active = false
		const keep = !!this.stop && !cancel && !this.discard
		this.settle(keep)
		if (keep) this.stop!()
		return keep
	}
}

type Pending = {
	pointer: number
	x: number
	y: number
	discard: boolean
	node: HTMLButtonElement
	timer: ReturnType<typeof setTimeout>
	hold?: Hold
}

export class HoldButton {
	private current?: Pending
	private suppressed = false
	constructor(
		private canStart: () => boolean,
		private open: (hold: Hold) => void,
		private close: () => void,
	) {}
	private otherTouch = (e: PointerEvent) => {
		if (this.current && e.pointerId !== this.current.pointer && e.pointerType !== 'mouse') this.cancel()
	}
	private hide = () => {
		if (document.hidden) this.cancel()
	}
	down(e: PointerEvent & { currentTarget: HTMLButtonElement }) {
		if (this.current) return
		this.suppressed = false
		if (!this.canStart() || !e.isPrimary || e.button !== 0 || !['touch', 'pen'].includes(e.pointerType))
			return
		const node = e.currentTarget
		const pointer = e.pointerId
		try {
			node.setPointerCapture(pointer)
		} catch {
			return
		}
		const timer = setTimeout(() => {
			const t = this.current
			if (!t || t.discard || !this.canStart()) return
			this.suppressed = true
			t.hold = new Hold()
			this.open(t.hold)
		}, 350)
		this.current = { pointer, x: e.clientX, y: e.clientY, node, timer, discard: false }
		window.addEventListener('pointerdown', this.otherTouch, true)
		window.addEventListener('pagehide', this.cancel)
		document.addEventListener('visibilitychange', this.hide)
	}
	eat(e: MouseEvent) {
		const skip = this.suppressed && e.detail !== 0
		this.suppressed = false
		return skip
	}
	move(e: PointerEvent) {
		const t = this.current
		if (!t || t.pointer !== e.pointerId) return
		// At the left edge, the former left-swipe-only gesture was unreachable.
		t.discard = t.y - e.clientY >= 72 || Math.abs(t.x - e.clientX) >= 72
		if (t.hold) t.hold.discard = t.discard
	}
	up(e: PointerEvent, cancel = false) {
		if (this.current?.pointer !== e.pointerId) return
		if (!cancel) this.move(e)
		this.end(cancel)
	}
	cancel = () => this.end(true)
	private end(cancel: boolean) {
		const t = this.current
		if (!t) return
		this.current = undefined
		clearTimeout(t.timer)
		window.removeEventListener('pointerdown', this.otherTouch, true)
		window.removeEventListener('pagehide', this.cancel)
		document.removeEventListener('visibilitychange', this.hide)
		if (t.node.hasPointerCapture?.(t.pointer)) t.node.releasePointerCapture(t.pointer)
		this.suppressed = !!t.hold || t.discard || cancel
		if (t.hold && !t.hold.finish(cancel)) this.close()
	}
}
