import { blockedMove, dropAnchor } from './cards'
import { clearProject, dropProject, highlightProject } from './projectDrop'
import type { BoardModel, Column } from './model.svelte'
import type { Card, Lane } from './hierarchy'

type Source = {
	task: Card
	lane: Lane
	pointer: number
	x: number
	y: number
	root: HTMLElement
	columns: Column[]
}
type Drop = { lane: Lane; before: number; x: number; y: number; width: number }

function edgeDelta(position: number, size: number, elapsed: number) {
	const border = Math.min(42, size / 4)
	if (position < 0 || position > size) return 0
	if (position < border) return -elapsed * (1 - position / border)
	if (position > size - border) return elapsed * (1 - (size - position) / border)
	return 0
}

/** Use the pick-up order until release. A newer server snapshot invalidates the drop. */
export class BoardDrag {
	private board: BoardModel
	private source?: Source
	private x = 0
	private y = 0
	private frame = 0
	private last = 0
	private clearClick = 0
	private listeners?: AbortController
	landing = $state.raw<AbortController | null>(null)
	suppress = false
	moving = $state.raw<Source | null>(null)
	preview = $state.raw({ x: 0, y: 0 })
	mark = $state.raw<Drop | null>(null)
	hint = $state('')

	constructor(board: BoardModel) {
		this.board = board
	}

	arm(event: PointerEvent, lane: Lane, task: Card) {
		if (
			!this.board.orderable ||
			event.button !== 0 ||
			!event.isPrimary ||
			this.source ||
			!this.board.editable(task) ||
			this.board.pending.has('task:' + task.id)
		)
			return
		const root = (event.currentTarget as HTMLElement).closest<HTMLElement>('[data-track]')
		if (!root) return
		this.source = {
			task,
			lane,
			pointer: event.pointerId,
			x: event.clientX,
			y: event.clientY,
			root,
			columns: this.board.columns,
		}
		this.listeners = new AbortController()
		const { signal } = this.listeners
		window.addEventListener('pointermove', this.move, { signal })
		window.addEventListener('pointerup', this.release, { signal })
		window.addEventListener('pointercancel', this.cancel, { signal })
		window.addEventListener('blur', this.cancel, { signal })
		document.addEventListener('visibilitychange', this.cancel, { signal })
		window.addEventListener('keydown', this.escape, { signal })
	}

	private escape = (event: KeyboardEvent) => {
		if (event.key === 'Escape') {
			event.preventDefault()
			this.cancel()
		}
	}

	private move = (event: PointerEvent) => {
		const source = this.source
		if (!source || event.pointerId !== source.pointer) return
		this.x = event.clientX
		this.y = event.clientY
		if (!this.moving) {
			if (Math.hypot(source.x - this.x, source.y - this.y) < 5) return
			this.moving = source
			this.last = performance.now()
			if (source.root.isConnected) source.root.setPointerCapture(event.pointerId)
		}
		if (!this.frame) this.frame = requestAnimationFrame(this.frameStep)
	}

	private frameStep = (time: number) => {
		this.frame = 0
		const source = this.moving
		if (!source || !source.root.isConnected || this.board.mask || !this.board.orderable) {
			this.cancel()
			return
		}
		const elapsed = Math.min(32, Math.max(time - this.last, 1))
		this.last = time
		if (this.preview.x !== this.x || this.preview.y !== this.y) this.preview = { x: this.x, y: this.y }
		if (this.measure(source, elapsed)) this.frame = requestAnimationFrame(this.frameStep)
	}

	private target(mark: Drop | null, hint = '') {
		const previous = this.mark
		if (
			previous?.lane !== mark?.lane ||
			previous?.before !== mark?.before ||
			previous?.x !== mark?.x ||
			previous?.y !== mark?.y ||
			previous?.width !== mark?.width
		)
			this.mark = mark
		if (this.hint !== hint) this.hint = hint
	}

	private measure(source: Source, elapsed: number) {
		const root = source.root
		const rect = root.getBoundingClientRect()
		if (this.y < rect.top || this.y > rect.bottom || this.x < rect.left || this.x > rect.right) {
			this.target(null)
			highlightProject(this.board, source.task, this.x, this.y)
			return false
		}
		clearProject(this.board)
		const hit = document.elementFromPoint(this.x, this.y)
		const viewport = hit?.closest('[data-lane]')?.querySelector<HTMLElement>('[data-viewport]')
		const box = viewport?.getBoundingClientRect()
		const dx = edgeDelta(this.x - rect.left, rect.width, elapsed)
		if (source.columns !== this.board.columns) {
			this.target(null, this.board.t('stale'))
			return false
		}
		let dy = 0
		let mark: Drop | null = null
		let hint = ''
		if (viewport && box && root.contains(viewport)) {
			const laneId = Number(viewport.dataset.viewport)
			const column = source.columns.find((col) => col.lane.id === laneId)
			if (!column) {
				this.target(null)
				return false
			}
			const issue = blockedMove(this.board.props, source.task, source.lane.id, column.lane)
			if (issue) hint = this.board.t(issue)
			else {
				dy = edgeDelta(this.y - box.top, box.height, elapsed)
				let index = 0
				let y = box.top + 6
				const row = hit?.closest<HTMLElement>('[data-row]')
				let mounted = false
				if (row && viewport.contains(row)) {
					const item = row.getBoundingClientRect()
					index = Number(row.dataset.row)
					y = item.top
					if (this.y > item.top + item.height / 2) {
						index++
						const next = row.nextElementSibling as HTMLElement | null
						y = Number(next?.dataset.row) === index ? next!.getBoundingClientRect().top : item.bottom
					}
					mounted = true
				} else {
					for (const element of viewport.querySelectorAll<HTMLElement>('[data-row]')) {
						mounted = true
						const item = element.getBoundingClientRect()
						index = Number(element.dataset.row)
						y = item.top
						if (this.y <= item.top + item.height / 2) break
						index++
						y = item.bottom
					}
				}
				const before =
					mounted || !column.cards.length
						? dropAnchor(column.cards, index, source.task.id, column.more)
						: undefined
				if (before === undefined) hint = this.board.t('unloaded')
				else if (before !== null) {
					mark = {
						lane: column.lane,
						before,
						x: box.left + 6,
						y: Math.min(box.bottom - 3, Math.max(box.top + 3, y)),
						width: box.width - 12,
					}
				}
			}
		}
		this.target(mark, hint)
		const left = root.scrollLeft
		const top = viewport?.scrollTop
		if (dx) root.scrollLeft += dx
		if (dy && viewport) viewport.scrollTop += dy
		return root.scrollLeft !== left || viewport?.scrollTop !== top
	}

	private release = (event: PointerEvent) => {
		if (this.source?.pointer !== event.pointerId) return
		const source = this.moving
		if (!source) return this.cancel()
		this.x = event.clientX
		this.y = event.clientY
		this.measure(source, 0)
		const mark = this.mark
		const current = source.columns === this.board.columns
		this.cancel()
		if (!current) this.board.inform('stale')
		else if (!mark && this.board.orderable) dropProject(this.board, source.task, this.x, this.y)
		else if (mark && this.board.orderable) void this.drop(source, mark)
	}

	private async drop(source: Source, mark: Drop) {
		// A touch drag can leave focus on the last station. Keep the drop
		// position until the receipt arrives, unless another interaction wins.
		const prior = document.activeElement
		const watch = new AbortController()
		this.landing = watch
		const release = () => {
			watch.abort()
			if (this.landing === watch) this.landing = null
		}
		const options = { capture: true, passive: true, signal: watch.signal }
		for (const type of ['pointerdown', 'wheel', 'keydown', 'visibilitychange'])
			document.addEventListener(type, release, options)
		// Moving a focused card removes its button. Its blur must not be
		// mistaken for the user switching to another window.
		window.addEventListener('blur', release, { signal: watch.signal })
		try {
			const saved = await this.board.move(source.task, source.lane.id, mark.lane, mark.before)
			if (
				!saved ||
				watch.signal.aborted ||
				!source.root.isConnected ||
				this.board.props.paused ||
				this.board.mask
			)
				return
			const current = document.activeElement
			if (
				current === document.body ||
				(current === prior &&
					current?.matches('button') &&
					source.root.closest('[data-board]')?.contains(current))
			)
				await this.board.locateAfterMove(source.task, mark.lane)
		} finally {
			release()
		}
	}

	cancel = () => {
		clearProject(this.board)
		this.landing?.abort()
		this.landing = null
		if (this.moving) {
			this.suppress = true
			this.clearClick = window.setTimeout(() => {
				this.suppress = false
			}, 0)
		}
		this.listeners?.abort()
		this.listeners = undefined
		this.source = undefined
		this.moving = null
		this.mark = null
		cancelAnimationFrame(this.frame)
		this.frame = 0
	}

	dispose() {
		this.cancel()
		clearTimeout(this.clearClick)
	}
}
