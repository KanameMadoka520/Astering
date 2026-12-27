import { Virtualizer, elementScroll, observeElementOffset, observeElementRect } from '@tanstack/virtual-core'
import { tick, untrack } from 'svelte'

type Entry = { key: string }
// A subtree can contain thousands of items even when the response's total is
// one. Keep ordinary pages native. Padding preserves sticky headers, CSS grid
// and SVG coordinate space without transforming focused rows.
export function visibleRange<T extends Entry>(
	root: () => HTMLElement | undefined,
	source: () => T[],
	estimate: () => number,
	header = 0,
) {
	const entries = $derived(source())
	const enabled = $derived(entries.length > 110)
	let from = $state(0),
		to = $state(0),
		before = $state(0),
		after = $state(0)
	function paint(list: Virtualizer<HTMLElement, HTMLElement>) {
		const items = list.getVirtualItems(),
			first = items[0],
			last = items.at(-1)
		from = first?.index ?? 0
		to = last ? last.index + 1 : 0
		before = Math.max(0, (first?.start ?? 0) - header)
		after = Math.max(0, list.getTotalSize() - (last?.end ?? 0) + header)
	}
	const viewport = new Virtualizer<HTMLElement, HTMLElement>({
		count: 0,
		getScrollElement: () => root() ?? null,
		estimateSize: () => 84,
		scrollMargin: header,
		scrollPaddingStart: header,
		scrollToFn: elementScroll,
		observeElementOffset,
		observeElementRect,
		onChange: paint,
		overscan: 5,
		useAnimationFrameWithResizeObserver: true,
	})
	$effect.pre(() => {
		if (!enabled) return
		const items = entries,
			size = estimate()
		untrack(() => {
			viewport.setOptions({
				...viewport.options,
				count: items.length,
				estimateSize: () => size,
				getItemKey: (i) => items[i]?.key ?? i,
			})
			paint(viewport)
		})
	})
	$effect(() => {
		if (!enabled || !root()) return
		return untrack(() => {
			const stop = viewport._didMount()
			viewport._willUpdate()
			return stop
		})
	})
	let ticket = 0
	return {
		get items() {
			return enabled ? entries.slice(from, to) : entries
		},
		get first() {
			return enabled ? from : 0
		},
		get before() {
			return enabled ? before : 0
		},
		get after() {
			return enabled ? after : 0
		},
		measure(node: HTMLElement) {
			if (!enabled) return
			viewport.measureElement(node)
			return () => viewport.measureElement(null)
		},
		async focus(index: number) {
			const parent = root(),
				sequence = ++ticket
			if (!parent || !entries[index]) return
			const key = entries[index].key
			const selector = '[data-index="' + index + '"] [data-open]'
			if (enabled && !parent.querySelector(selector)) {
				viewport.scrollToIndex(index, { align: 'center' })
				for (let i = 0; i < 4 && !parent.querySelector(selector); i++) {
					await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
					await tick()
					if (sequence !== ticket || entries[index]?.key !== key || !parent.isConnected) return
				}
			}
			if (!parent.isConnected || document.querySelector('dialog[open]')) return
			const target = parent.querySelector<HTMLElement>(selector)
			if (!target) return
			target.focus({ preventScroll: true })
			// Keep the horizontal time scale still. Native focus can obscure the
			// title under the sticky heading when navigating upward.
			const box = target.getBoundingClientRect(),
				frame = parent.getBoundingClientRect()
			const upper = frame.top + header
			const lower = frame.top + parent.clientHeight
			if (box.top < upper) parent.scrollTop += box.top - upper
			else if (box.bottom > lower) parent.scrollTop += box.bottom - lower
		},
	}
}
