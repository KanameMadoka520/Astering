import { getContext, setContext } from 'svelte'
import { provideInstance } from '../core/instance'
import { modules } from '../core/modules'
import type { Session } from '../core/session'
import type { Navigation } from '../core/navigation.svelte'

export function canTrack(guest: boolean, enabled: string[]) {
	return !guest && enabled.includes('time_tracking')
}
type Gate = { enabled: () => boolean; open: (task: number) => void }
const key = Symbol('tracking')
export function provideTracking(session: Session, nav: Navigation) {
	const gate = provideInstance(session)
	const enabled = () => !gate.isError && canTrack(!!session.guest, modules(gate.data))
	setContext<Gate>(key, {
		enabled,
		open: (task) => {
			if (enabled() && Number.isSafeInteger(task) && task > 0) nav.go('/time-tracking?task=' + task)
		},
	})
	return { gate, enabled }
}
export function tracking() {
	return getContext<Gate | undefined>(key)
}
