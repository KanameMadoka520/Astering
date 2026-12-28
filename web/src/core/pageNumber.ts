import type { Navigation } from './navigation.svelte'

/** One-based, decimal URLs only. A page is navigation, never an arbitrary search term. */
export function pageNumber(raw: string | null) {
	if (!raw || !/^[1-9]\d*$/.test(raw)) return 1
	const value = Number(raw)
	return Number.isSafeInteger(value) ? value : 1
}

/** Preserve other route state, including the fragment and repeated filters. */
export function pageAddress(current: URL, page: number) {
	const target = new URL(current)
	if (Number.isSafeInteger(page) && page > 1) target.searchParams.set('page', String(page))
	else target.searchParams.delete('page')
	return target.href
}

export function showPage(nav: Navigation, page: number, replace = false) {
	const next = pageAddress(nav.url, page)
	if (nav.url.href !== next) nav.go(next, replace)
}

/** Called only after a successful read of this page. Server totals win over retained UI state. */
export function reconcilePage(nav: Navigation, totalPages: number) {
	const values = nav.url.searchParams.getAll('page')
	if (!values.length) return
	const requested = pageNumber(values[0])
	const last = Math.max(1, totalPages)
	if (requested > last || requested === 1 || values.length !== 1)
		showPage(nav, Math.min(requested, last), true)
}
