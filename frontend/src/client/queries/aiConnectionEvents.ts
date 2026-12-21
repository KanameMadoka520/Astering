import type {QueryClient} from '@tanstack/vue-query'

export const aiSettingsKey = ['tcymc-ai', 'settings'] as const
export const connectionChoiceKeys = [
	['notes', 'live-connections'],
	['navigation', 'capabilities'],
	['navigation', 'options'],
] as const
export const aiConnectionKeys = [aiSettingsKey, ...connectionChoiceKeys] as const

// Expiration does not need a permanent polling loop or an open WebSocket.
// The server still enforces the deadline even on a suspended device.
export function nextShareRefresh(items?: readonly {expires_at?: string, next_expiry?: string}[], now = Date.now()) {
	let next = Infinity
	for (const item of items ?? []) {
		const expiry = item.expires_at ?? item.next_expiry
		if (!expiry) continue
		const remaining = Date.parse(expiry) - now
		if (remaining > 0) next = Math.min(next, remaining)
	}
	// Browsers store timer delays as signed 32-bit integers.
	return Number.isFinite(next) ? Math.min(next + 1000, 0x7fffffff) : false
}

// A grant can change while the first read is still in flight. A normal
// invalidation would join that old read and mark its stale answer fresh.
export async function refreshConnectionChoices(client: QueryClient, includeSettings = true) {
	const keys = includeSettings ? aiConnectionKeys : connectionChoiceKeys
	await Promise.all(keys.map(async queryKey => {
		const state = client.getQueryState(queryKey)
		if (!state) return
		if (state.data === undefined && state.fetchStatus === 'fetching') {
			await client.cancelQueries({
				queryKey,
				exact: true,
			})
		}
		await client.invalidateQueries({
			queryKey,
			exact: true,
		})
	}))
}
