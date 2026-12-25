import {nextTick, watch} from 'vue'
import type {RouteLocationNormalizedLoaded} from 'vue-router'
import type {DestinationFocus} from '@/helpers/navigation/parse'
import type {useNavigationPage} from './page'

// Router completion precedes async view data and transitions. Wait for
// the specific page to mount without polling or keeping a global queue.
// A route change, cancellation or slow load must disarm the action.
export async function awaitDestination(
	focus: DestinationFocus,
	surface: ReturnType<typeof useNavigationPage>,
	route: RouteLocationNormalizedLoaded,
	signal: AbortSignal,
) {
	const path = route.fullPath
	const note = Number(route.params.noteId)
	const view = Number(route.params.viewId)
	function ready() {
		if (route.fullPath !== path || signal.aborted) return false
		const active = surface.value
		if (focus.kind === 'noteSection') {
			return active?.kind === 'notes' && active.note() === note && active.ready()
		}
		if (active?.kind !== 'board' || !view) return false
		const columns = active.columns()
		return columns.length > 0 && columns.every(row => row.project_view_id === view)
	}
	await nextTick()
	if (signal.aborted || path !== route.fullPath) return false
	if (ready()) return true
	return new Promise<boolean>(resolve => {
		const stop = watch([ready, () => route.fullPath], ([usable, current]) => {
			if (usable || current !== path) finish()
		}, {flush: 'post'})
		const timer = setTimeout(finish, 4500)
		function finish() {
			stop()
			clearTimeout(timer)
			signal.removeEventListener('abort', finish)
			resolve(ready())
		}
		signal.addEventListener('abort', finish, {once: true})
	})
}
