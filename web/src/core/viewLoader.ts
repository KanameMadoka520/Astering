import { publicViewAssets, refillViewAssets, staticPath } from './viewAssets'

// A failed module-map entry may survive until the document is discarded.
// Recover one public entry without reloading or repeating a business
// operation. A controlling worker gets the entire initial attempt.
const recent: number[] = []
const rebound = new Map<string, Promise<unknown>>()
const attempts = new Map<string, number>()
const failed = new Set<string>()
const manualFailures = new Map<string, string>()
const blocked = new Set<string>()
const rejectedByWorker = new Set<string>()
let watching = false
let policyOverflow = false
type ScriptTiming = Pick<
	PerformanceResourceTiming,
	'initiatorType' | 'responseStatus' | 'redirectStart' | 'startTime'
>
const scriptTimings = new Map<string, ScriptTiming>()
let timingObserver: PerformanceObserver | undefined

export function viewPath(id: string, registry: string) {
	if (!/^[\w/-]+$/.test(id)) return
	const pairs = registry.split(' ').filter((pair) => pair.startsWith(id + '='))
	if (pairs.length !== 1) return
	const name = pairs[0].slice(id.length + 1)
	if (/^[\w-]+-[\w-]{8}\.js$/.test(name)) return '/assets/' + name
}

export function retryKind(error: unknown) {
	if (!(error instanceof Error)) return
	if (error.message.startsWith('Unable to preload CSS for ')) return 'style'
	if (error.name !== 'TypeError') return
	if (error.message.startsWith('Failed to fetch dynamically imported module: ')) return 'fragment'
	if (
		error.message.startsWith('error loading dynamically imported module: ') ||
		error.message === 'Importing a module script failed.'
	)
		return 'normal'
}

export function recoveryProof(status: number | undefined, redirected: boolean) {
	if (redirected) return
	if (status === 502 || status === 503 || status === 504) return 'transient'
	if (!status) return 'verify'
}

// A busy tab can fill the browser's resource timing buffer before a route is
// opened. Retain only the most recent signal for public, hashed scripts and
// styles. Never grow the browser buffer, clear other metrics, or keep entries.
function observeTimings(entries: PerformanceEntry[]) {
	for (const entry of entries as PerformanceResourceTiming[]) {
		const { initiatorType, startTime, responseStatus, redirectStart } = entry
		if (initiatorType !== 'script' && initiatorType !== 'link') continue
		if (!entry.name.startsWith(location.origin + '/assets/')) continue
		const path = staticPath(entry.name)
		if (!path || (scriptTimings.get(path)?.startTime ?? -1) > startTime) continue
		scriptTimings.delete(path)
		if (scriptTimings.size >= 96) scriptTimings.delete(scriptTimings.keys().next().value!)
		scriptTimings.set(path, { initiatorType, startTime, responseStatus, redirectStart })
	}
}

function moduleTiming(path: string) {
	if (timingObserver) observeTimings(timingObserver.takeRecords())
	const observed = scriptTimings.get(path)
	const url = location.origin + path
	const entries = performance.getEntriesByName(url, 'resource') as PerformanceResourceTiming[]
	const native = entries.filter((entry) => ['link', 'script'].includes(entry.initiatorType)).at(-1)
	return !native || (observed && observed.startTime >= native.startTime) ? observed : native
}

function evidence(path: string) {
	if (policyOverflow || blocked.has(path)) return
	const timing = moduleTiming(path)
	return recoveryProof(timing?.responseStatus, !!timing?.redirectStart)
}

// Vite emits a plain import without a modulepreload link for small leaves.
// Chromium retains their failures too. A user retry needs the exact build
// entry in both the import error and a failed native script timing record.
export function unlinkedRetry(
	manual: boolean,
	error: Error,
	expected: string,
	timing?: Pick<PerformanceResourceTiming, 'initiatorType' | 'responseStatus' | 'redirectStart'>,
) {
	return (
		manual &&
		error.name === 'TypeError' &&
		error.message === 'Failed to fetch dynamically imported module: ' + expected &&
		timing?.initiatorType === 'script' &&
		recoveryProof(timing.responseStatus, !!timing.redirectStart) === 'transient'
	)
}

// Some engines hide the status and redirect chain behind a module-map error.
// Check the exact public asset without following a redirect or sending cookies.
async function available(path: string) {
	const proof = evidence(path)
	if (proof !== 'verify') return proof === 'transient'
	try {
		const response = await fetch(path, {
			method: 'HEAD',
			mode: 'same-origin',
			credentials: 'omit',
			redirect: 'error',
			cache: 'no-store',
			referrerPolicy: 'no-referrer',
			signal: AbortSignal.timeout(1500),
		})
		const control =
			response.headers
				.get('cache-control')
				?.toLowerCase()
				.split(/\s*,\s*/) ?? []
		const type = response.headers.get('content-type')?.split(';', 1)[0].trim().toLowerCase()
		const expected = path.endsWith('.css') ? ['text/css'] : ['application/javascript', 'text/javascript']
		return (
			!blocked.has(path) &&
			response.status === 200 &&
			expected.includes(type ?? '') &&
			control.includes('public') &&
			control.includes('immutable') &&
			!control.includes('private') &&
			!control.includes('no-store')
		)
	} catch {
		return false
	}
}

function controller() {
	try {
		return navigator.serviceWorker?.controller
	} catch {
		return undefined
	}
}

function again() {
	const time = performance.now()
	while (recent.length && time - recent[0] > 10000) recent.shift()
	if (recent.length >= 3) return false
	recent.push(time)
	return true
}

// A prior retry URL may itself be cached as a failed module. Reserve a
// bounded set of import identities for later *user* attempts. Never loop.
export function retrySuffix(attempt: number, webkit: boolean) {
	if (!Number.isInteger(attempt) || attempt < 1 || attempt > 3) return
	return webkit ? '?resume=' + attempt : '#resume' + attempt
}

function watch() {
	if (watching) return
	watching = true
	if (
		typeof PerformanceObserver !== 'undefined' &&
		PerformanceObserver.supportedEntryTypes?.includes('resource')
	) {
		timingObserver = new PerformanceObserver((batch) => observeTimings(batch.getEntries()))
		timingObserver.observe({ type: 'resource' })
	}
	// WebKit reports a generic TypeError without the URL. Record only the
	// same-origin module preload itself, not other elements or response text.
	window.addEventListener(
		'error',
		(event) => {
			const link = event.target
			if (!(link instanceof HTMLLinkElement) || !['modulepreload', 'stylesheet'].includes(link.rel)) return
			const path = staticPath(link.href)
			if (!path) return
			if (failed.size < 96) failed.add(path)
			// A manual body GET requires a native failure as well as a build entry.
			if (event.isTrusted) {
				if (manualFailures.size >= 96) manualFailures.delete(manualFailures.keys().next().value!)
				manualFailures.set(path, location.pathname)
			}
		},
		true,
	)
	window.addEventListener('securitypolicyviolation', (event) => {
		if (!event.isTrusted || event.disposition !== 'enforce') return
		const path = staticPath(event.blockedURI)
		if (!path || blocked.has(path)) return
		if (blocked.size >= 96) policyOverflow = true
		else blocked.add(path)
	})
}

function viewFailures() {
	if (!manualFailures.size) return []
	const registered = publicViewAssets(
		document.head.querySelector<HTMLMetaElement>('meta[name="astering:views"]')?.content ?? '',
		document.head.querySelector<HTMLMetaElement>('meta[name="astering:view-assets"]')?.content ?? '',
	)
	return [...manualFailures]
		.filter(([path, page]) => page === location.pathname && registered.has(path) && evidence(path))
		.map(([path]) => path)
}

export function hasViewFailures() {
	return viewFailures().length > 0
}

export async function recoverViewAssets(signal: AbortSignal) {
	const selected = viewFailures()
	const restored = await refillViewAssets(selected, signal, (path) => !!evidence(path))
	for (const path of restored) manualFailures.delete(path)
	return restored.length === selected.length
}

export function openView<T>(id: string, load: () => Promise<T>, manual = false): Promise<T> {
	if (import.meta.env.DEV) return load()
	if (rebound.has(id)) return rebound.get(id) as Promise<T>
	const handled = !!controller()
	const previousFailure = rejectedByWorker.has(id)
	watch()
	return load().catch(async (error: unknown) => {
		const kind = retryKind(error)
		if (!kind || !(error instanceof Error)) throw error
		// If a worker has exhausted its retries, the browser may still remember
		// the failed module even when the network recovers. Only a *later*
		// invocation may give that module another identity. CSS is repaired
		// by Vite on the next invocation and needs no additional request.
		const worker = handled || !!controller()
		if (worker) {
			if (kind === 'style') throw error
			rejectedByWorker.add(id)
			if (!previousFailure) throw error
		}
		// WebKit can report offline with a reachable private origin. Suppress
		// speculation in that state, but honor an explicit, bounded retry.
		if (!manual && !navigator.onLine) throw error
		if (rebound.has(id)) return rebound.get(id) as Promise<T>
		// Only import a key supplied by the call site and this build's registry.
		// No request value, logged error or user-selected path can supply a module.
		const registry = document.head.querySelector<HTMLMetaElement>('meta[name="astering:views"]')?.content
		const path =
			kind === 'style'
				? staticPath(error.message.slice('Unable to preload CSS for '.length))
				: viewPath(id, registry ?? '')
		if (!path || !evidence(path)) throw error
		if (!failed.has(path) && !unlinkedRetry(manual, error, location.origin + path, moduleTiming(path)))
			throw error
		const direct = kind !== 'style'
		const attempt = (attempts.get(id) ?? 0) + 1
		const alternate = retrySuffix(attempt, error.message === 'Importing a module script failed.')
		if (direct && !alternate) throw error
		// Adjacent panels can consume the whole automatic retry budget in
		// one outage. A retry button may use the remaining per-module
		// identities. It cannot generate a fourth URL or start a loop.
		if (!(manual && direct) && !again()) throw error
		const delay = worker ? Promise.resolve() : new Promise<void>((ready) => setTimeout(ready, 160))
		const next = delay.then(async () => {
			if (!manual && !navigator.onLine) throw error
			if (direct) attempts.set(id, attempt)
			if (!(await available(path)) || (!manual && !navigator.onLine)) throw error
			// The fragment reuses the immutable request URL. WebKit also caches
			// the failed preload without its fragment, so it needs a fixed query.
			if (direct) {
				return import(/* @vite-ignore */ path + alternate) as Promise<T>
			}
			return load()
		})
		if (direct) {
			rebound.set(id, next)
			void next.catch(() => rebound.delete(id))
		}
		return next
	})
}
