import { getContext, onDestroy, setContext } from 'svelte'
import type { Navigation } from '../core/navigation.svelte'
import { parentLocation, type Direction, type VoiceTrail } from '../speech/trail'

const key = Symbol('navigation-island')
type Source = {
	readonly nav: Navigation
	readonly zh: boolean
	readonly account: AbortSignal
	readonly enabled: boolean
	trail: VoiceTrail
	beforeMove: () => void
	arrived: () => void
}

// The shell and a modal task drawer share one observer and one account-bound
// trail. When a dialog is open, the rest of the document is inert.
export function provideIsland(source: Source) {
	const { trail } = source
	let previousIndex: number | undefined
	let choices = $state.raw({ back: false, forward: false, parent: false })
	let drawer = $state.raw<HTMLElement>()
	onDestroy(() => trail.clear())
	$effect(() => {
		const { nav, account, enabled } = source
		const url = nav.url
		if (!enabled || account.aborted) {
			trail.clear()
			previousIndex = undefined
			choices = { back: false, forward: false, parent: false }
			return
		}
		const index = nav.historyIndex
		trail.visit(url, account, index === previousIndex)
		previousIndex = index
		const available = (direction: Direction) => Boolean(trail.destination(url, account, direction))
		choices = {
			back: available('back'),
			forward: available('forward'),
			parent: Boolean(parentLocation(url, location.origin)),
		}
	})
	const island = {
		source,
		get choices() {
			return choices
		},
		get inDrawer() {
			return !!drawer
		},
		mount(node: HTMLElement) {
			drawer = node
			return () => {
				if (drawer === node) drawer = undefined
			}
		},
		go(direction: Direction) {
			const { nav, account, enabled } = source
			if (!enabled || account.aborted) return
			source.beforeMove()
			const result = trail.move(
				nav.url,
				account,
				direction,
				(path) => {
					const from = nav.url
					nav.go(path)
					return nav.url !== from
				},
				true,
			)
			if (result === 'moved') source.arrived()
		},
	}
	setContext(key, island)
	return island
}

export type Island = ReturnType<typeof provideIsland>
export const useIsland = () => getContext<Island | undefined>(key)
