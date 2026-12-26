import { onMount } from 'svelte'
import { createQuery } from '@tanstack/svelte-query'
import type { Session } from '../core/session'
import { systemStatus } from '@sdk/sdk.gen'

const frequent = 5000,
	background = 60000
export function monitor(session: Session, enabled: () => boolean) {
	let observed = $state(0),
		foreground = $state(!document.hidden)
	let detailed = $state(false)
	const active = $derived(!session.guest && foreground && enabled() && (observed > 0 || detailed))
	const server = createQuery(() => {
		const interval = detailed ? frequent : background
		return {
			queryKey: ['system-status'],
			enabled: active,
			queryFn: async ({ signal }) => (await systemStatus({ client: session.client, signal })).data,
			retry: false,
			staleTime: interval,
			refetchInterval: active ? interval : (false as const),
			refetchIntervalInBackground: false,
		}
	})
	onMount(() => {
		const change = () => (foreground = !document.hidden)
		document.addEventListener('visibilitychange', change)
		return () => document.removeEventListener('visibilitychange', change)
	})
	function attach(element: HTMLElement) {
		let visible = false
		const mark = (next: boolean) => {
			if (next === visible) return
			visible = next
			observed += next ? 1 : -1
		}
		const observer = new IntersectionObserver(([entry]) => {
			if (entry) mark(entry.isIntersecting)
		})
		observer.observe(element)
		return () => {
			observer.disconnect()
			mark(false)
		}
	}
	return {
		server,
		attach,
		get detailed() {
			return detailed
		},
		open() {
			if (session.guest || !enabled()) return
			detailed = true
			if (!server.isFetching && Date.now() - server.dataUpdatedAt > frequent) void server.refetch()
		},
		close() {
			detailed = false
		},
	}
}
export type Monitor = ReturnType<typeof monitor>
