import { cloudValue, saveCloud, seedCloud, watchCloud } from '../core/cloudPreferences'
import type { Session } from '../core/session'
import type { BoardProps } from './types'

export type Display = {
	mode: 'cards' | 'groups'
	layout: 'rail' | 'ledger'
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
		layout: v?.layout === 'ledger' ? 'ledger' : 'rail',
		shortcuts: v?.shortcuts === true,
		mode: v?.mode === 'groups' ? 'groups' : 'cards',
		density: v?.density === 'compact' ? 'compact' : 'normal',
		width: width && typeof width === 'number' && width >= 280 && width <= 416 ? Math.round(width) : 316,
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
			? [
					...new Set(
						v.collapsed
							.slice(-400)
							.filter((id) => typeof id === 'string' && /^-?\d{1,16}:\d{1,16}$/.test(id)),
					),
				]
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

// Keep the existing 40-view limit and leave room for other frontend settings.
function boundedViews(views: Registry['views'], first?: string) {
	const selected: Registry['views'] = {}
	let bytes = 2
	for (const [view, value] of Object.entries(views)
		.sort(
			([aId, a], [bId, b]) =>
				Number(bId === first) - Number(aId === first) || (b?.used ?? 0) - (a?.used ?? 0),
		)
		.slice(0, 40)) {
		bytes += view.length + JSON.stringify(value).length + 4
		if (bytes > 24 * 1024) break
		selected[view] = value
	}
	return selected
}

export function boardPreferences(
	session: Session | undefined,
	legacyKey: string,
	view: string,
	scheduled = false,
) {
	const local = preferences(legacyKey, view)
	const cloudKey = scheduled ? 'board.schedule' : 'board.display'
	if (!session || session.guest) return { ...local, watch: (_onChange: (value: Display) => void) => () => {} }
	const owner = session
	if (cloudValue(owner, cloudKey) === undefined) {
		const legacy = boundedViews(read(legacyKey).views)
		if (Object.keys(legacy).length) seedCloud(owner, cloudKey, legacy)
	}
	const values = (value: unknown): Registry['views'] =>
		value && typeof value === 'object' && !Array.isArray(value) ? (value as Registry['views']) : {}
	const current = () => values(cloudValue(owner, cloudKey))
	const load = () => normalize(current()[view])
	return {
		load,
		watch(onChange: (value: Display) => void) {
			let previous = JSON.stringify(load())
			return watchCloud(owner, cloudKey, (value) => {
				const next = normalize(values(value)[view])
				const encoded = JSON.stringify(next)
				if (previous === encoded) return
				previous = encoded
				onChange(next)
			})
		},
		save(patch: Partial<Display>) {
			if (owner.signal.aborted) return load()
			const previous = current()
			const value = normalize({ ...previous[view], ...patch })
			const used = Date.now()
			const trimmed = boundedViews({ ...previous, [view]: { ...value, used } }, view)
			const delta: Record<string, (Partial<Display> & { used: number }) | null> = {
				[view]: {
					...Object.fromEntries(Object.keys(patch).map((field) => [field, value[field as keyof Display]])),
					used,
				},
			}
			for (const key of Object.keys(previous)) if (!Object.hasOwn(trimmed, key)) delta[key] = null
			saveCloud(owner, cloudKey, delta)
			return value
		},
	}
}
