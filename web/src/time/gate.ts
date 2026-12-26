import { getContext, setContext } from 'svelte'
import { info } from '@sdk/sdk.gen'
import { createQuery } from '@tanstack/svelte-query'
import type { Session } from '../core/session'
import type { Navigation } from '../core/navigation.svelte'

export function canTrack(guest: boolean, features?: string[] | null) {
	return !guest && Array.isArray(features) && features.includes('time_tracking')
}
type Gate = { enabled: () => boolean; open: (task: number) => void }
const key = Symbol('tracking')
export function provideTracking(session: Session, nav: Navigation) {
	const gate = createQuery(() => ({
		queryKey: ['settings', 'capabilities'],
		enabled: !session.guest,
		staleTime: 60000,
		retry: false,
		queryFn: async ({ signal }) => (await info({ client: session.client, signal })).data,
	}))
	const enabled = () => !gate.isError && canTrack(!!session.guest, gate.data?.enabled_pro_features)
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
