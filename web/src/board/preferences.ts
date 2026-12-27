import type { BoardProps } from './types'

export type Display = {
	mode: 'cards' | 'groups'
	density: 'compact' | 'normal'
	width: number
	showParents: boolean
	showCovers: boolean
	showPeople: boolean
	showLabels: boolean
	collapsed: string[]
	collapsedLanes: number[]
	shortcuts: boolean
}

type Registry = {
	views: Record<string, Display & { used: number }>
	clock: number
}

const volatile = new Map<string, string>()

export function clearBoardPreferences() {
	volatile.clear()
}

// v2 and v3 share the identity, view and group keys. We never store names, queries or drafts here.
export function storageKey(props: Pick<BoardProps, 'apiBaseUrl' | 'userId' | 'identityType'>) {
	const { apiBaseUrl = '/api/v2', identityType = 1, userId } = props
	return 'kanban-display:v1:' + JSON.stringify([apiBaseUrl, identityType, userId])
}

function normalize(v?: Partial<Display>): Display {
	const width = v?.width
	return {
		shortcuts: v?.shortcuts === true,
		mode: v?.mode === 'groups' ? 'groups' : 'cards',
		density: v?.density === 'compact' ? 'compact' : 'normal',
		width: width && width >= 280 && width <= 416 ? Math.round(width) : 316,
		showParents: v?.showParents !== false,
		showCovers: v?.showCovers !== false,
		showPeople: v?.showPeople !== false,
		showLabels: v?.showLabels !== false,
		// The old collapsedBuckets object was keyed by project only. Never read or
		// change it across identities. Lane numbers below are local to this view.
		collapsedLanes: Array.isArray(v?.collapsedLanes)
			? [...new Set(v.collapsedLanes.filter((id) => Number.isSafeInteger(id) && id > 0))].slice(-400)
			: [],
		collapsed: Array.isArray(v?.collapsed)
			? [...new Set(v.collapsed.slice(-400).filter((id) => typeof id === 'string' && /^-?\d+:\d+$/.test(id)))]
			: [],
	}
}

function read(key: string): Registry {
	const registry: Registry = { views: {}, clock: 0 }
	try {
		const raw = volatile.get(key) ?? localStorage.getItem(key)
		if (!raw) return registry
		const data = JSON.parse(raw)
		for (const [view, value] of Object.entries(data.views)) {
			if (!/^-?\d+:\d+$/.test(view) || !value || typeof value !== 'object') continue
			const used =
				'used' in value && typeof value.used === 'number' && Number.isSafeInteger(value.used) ? value.used : 0
			registry.views[view] = { ...normalize(value), used }
			registry.clock = Math.max(registry.clock, used)
		}
	} catch {
		// Browser storage may be blocked or the legacy value malformed.
	}
	return registry
}

export function preferences(key: string, view: string) {
	function load() {
		return normalize(read(key).views[view])
	}

	function save(patch: Partial<Display>) {
		const registry = read(key)
		const next = normalize({ ...registry.views[view], ...patch })
		registry.views[view] = { ...next, used: ++registry.clock }
		registry.views = Object.fromEntries(
			Object.entries(registry.views)
				.sort(([, a], [, b]) => b.used - a.used)
				.slice(0, 40),
		)
		const data = JSON.stringify(registry)
		try {
			localStorage.setItem(key, data)
			volatile.delete(key)
		} catch {
			volatile.set(key, data)
		}
		return next
	}

	return { load, save }
}
