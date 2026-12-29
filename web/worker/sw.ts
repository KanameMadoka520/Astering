// Classic service worker, compatible with the .81 registration at /sw.js.
// The build emits a list of public files. Installation performs zero prefetches.
declare const __BUILD__: { version: string; id: string; files: string[] }
const build = __BUILD__
const worker = self as unknown as ServiceWorkerGlobalScope
const scope = worker.registration.scope
const prefix = 'astering-static:' + encodeURIComponent(scope) + ':'
const current = prefix + build.id
const types: Record<string, string[]> = {
	js: ['application/javascript', 'text/javascript'],
	css: ['text/css'],
	woff2: ['font/woff2'],
	svg: ['image/svg+xml'],
	webp: ['image/webp'],
	jpg: ['image/jpeg'],
	png: ['image/png'],
	avif: ['image/avif'],
	glb: ['model/gltf-binary'],
	wasm: ['application/wasm'],
}
const allowed = new Map<string, string[]>()
for (const path of build.files) {
	const match = /^assets\/[a-zA-Z0-9._-]+-[a-zA-Z0-9_-]{8}\.([a-z0-9]+)$/.exec(path)
	if (match && Object.hasOwn(types, match[1])) allowed.set(new URL(path, scope).href, types[match[1]])
}

// CacheStorage does not expire HTTP responses by itself. Only reuse
// explicitly fresh immutable files, even if an old cache still has a key.
function fresh(response: Response, directives: string[]) {
	const max = directives.filter((d) => /^max-age(?:\s*=|$)/.test(d))
	if (max.length !== 1) return false
	const seconds = Number(/^max-age\s*=\s*(\d{1,10})$/.exec(max[0])?.[1])
	const issued = Date.parse(response.headers.get('date') ?? '')
	const age = response.headers.get('age') ?? '0'
	return (
		seconds > 0 &&
		seconds <= 31536000 &&
		Number.isFinite(issued) &&
		/^\d+$/.test(age) &&
		Number(age) < seconds &&
		Date.now() < issued + seconds * 1000
	)
}

function valid(response: Response, request: Request, formats: string[]) {
	if (
		response.status !== 200 ||
		response.type !== 'basic' ||
		response.redirected ||
		response.url !== request.url
	)
		return false
	const directives = (response.headers.get('cache-control') || '')
		.toLowerCase()
		.split(',')
		.map((d) => d.trim())
	const vary = (response.headers.get('vary') || '')
		.toLowerCase()
		.split(',')
		.map((d) => d.trim())
	const mime = (response.headers.get('content-type') || '').toLowerCase().split(';')[0].trim()
	return (
		formats.includes(mime) &&
		directives.includes('public') &&
		directives.includes('immutable') &&
		fresh(response, directives) &&
		!directives.some((d) => /^(?:private|no-store|no-cache)(?:\s*=|$)/.test(d)) &&
		vary.every((name) => !name || name === 'accept-encoding') &&
		!response.headers.has('content-range')
	)
}

// The page can identify a matching board build but cannot supply URLs.
// Speculation is limited to two public files once per worker lifetime.
const entry = build.files.find((path) => /^assets\/index-[a-zA-Z0-9_-]{8}\.js$/.test(path))
const resume = entry ? 'astering:resume:' + entry.slice(-11, -3) : undefined
const board = build.files.find((path) => /^assets\/Board-[a-zA-Z0-9_-]{8}\.js$/.test(path))
const preparation = board ? 'astering:board:' + board.slice(-11, -3) : undefined
const details = new Set(
	build.files
		.filter((path) => /^assets\/DetailFields-[a-zA-Z0-9_-]{8}\.(?:js|css)$/.test(path))
		.map((path) => new URL(path, scope).href),
)
const warming = new Map<string, Promise<Response | undefined>>()
async function warm(url: string, formats: string[]) {
	const controller = new AbortController()
	const timer = setTimeout(() => controller.abort(), 2300)
	try {
		const cache = await caches.open(current)
		const request = new Request(url, {
			credentials: 'omit',
			redirect: 'error',
			referrerPolicy: 'no-referrer',
			mode: 'same-origin',
			priority: 'low',
			signal: controller.signal,
		})
		const found = await cache.match(request)
		if (found && valid(found, request, formats)) return found
		const response = await fetch(request)
		if (!valid(response, request, formats) || !response.body) {
			controller.abort()
			return
		}
		// Avoid caching an unexpectedly large or incomplete asset.
		const reader = response.clone().body!.getReader()
		let bytes = 0
		while (true) {
			const { done, value } = await reader.read()
			if (done) break
			bytes += value.byteLength
			if (bytes > 384 * 1024) {
				controller.abort()
				return
			}
		}
		if (!bytes) return
		await cache.put(request, response.clone()).catch(() => undefined)
		return response
	} catch {
		// Timeouts, eviction, and partial deployments retain normal loading.
	} finally {
		clearTimeout(timer)
	}
}
function prepare(event: ExtendableMessageEvent) {
	const source = event.source
	if (!source || !('visibilityState' in source) || source.visibilityState !== 'visible' || details.size > 2)
		return
	for (const url of details) {
		details.delete(url)
		const formats = allowed.get(url)
		if (!formats) continue
		const pending = warm(url, formats)
		warming.set(url, pending)
		event.waitUntil(pending.finally(() => warming.delete(url)))
	}
}
// A failed module load can stay rejected for the life of a document.
// Recover before it reaches the module map, only for this build's public
// scripts and styles. Bound retries across tabs when an origin is down.
const retries: number[] = []
function retryable(request: Request) {
	return (
		(request.destination === 'script' || request.destination === 'style') &&
		!request.signal.aborted &&
		worker.navigator.onLine !== false
	)
}
function reserveRetry() {
	const now = performance.now()
	while (retries.length && now - retries[0] > 10000) retries.shift()
	if (retries.length >= 3) return false
	retries.push(now)
	return true
}
// A fingerprint identifies an exact build file. Redirects (including
// sign-in pages) must never be treated as that file or be retried.
async function directAsset(request: Request) {
	const response = await fetch(request, { redirect: 'manual' })
	return response.type === 'opaqueredirect' && request.redirect !== 'manual' ? Response.error() : response
}
// A network handoff tends to interrupt several imports together. Elect
// one of the failed requests as a probe. Only after a verified immutable
// response can its peers retry. An unavailable origin still sees at most
// three probes per ten seconds across all controlled windows.
type Recovery = { urls: Set<string>; ready: Promise<boolean> }
const recoveries = new Set<Recovery>()

async function recoverAsset(request: Request, formats: string[]) {
	// A second batch can recover a larger route without extending the
	// origin-wide retry budget. Never retry a URL twice in a pending batch.
	let available: Recovery | undefined
	for (const group of recoveries) {
		if (group.urls.has(request.url)) return
		if (group.urls.size < 24) available = group
	}
	if (available) {
		available.urls.add(request.url)
		if ((await available.ready) && retryable(request)) return directAsset(request)
		return
	}
	if (!reserveRetry()) return
	const probe = new Promise<void>((resolve) => setTimeout(resolve, 140)).then(() =>
		retryable(request) ? directAsset(request) : undefined,
	)
	let timer: ReturnType<typeof setTimeout>
	const ready = new Promise<boolean>((resolve) => {
		// Never let an unrelated slow connection block future recoveries.
		timer = setTimeout(() => resolve(false), 3500)
		void probe.then(
			(response) => resolve(!!response && valid(response, request, formats)),
			() => resolve(false),
		)
	})
	const group = { urls: new Set([request.url]), ready }
	recoveries.add(group)
	void ready.then(() => {
		clearTimeout(timer)
		recoveries.delete(group)
	})
	return probe
}

async function loadAsset(request: Request, formats: string[]) {
	if (!retryable(request)) return directAsset(request)
	let response: Response | undefined
	try {
		response = await directAsset(request)
		if (
			![502, 503, 504].includes(response.status) ||
			response.redirected ||
			response.headers.has('retry-after') ||
			!retryable(request)
		)
			return response
	} catch (error) {
		if (!(error instanceof TypeError) || !retryable(request)) throw error
	}
	// Keep an explicit server response if the second connection fails.
	try {
		const next = await recoverAsset(request, formats)
		if (next) {
			void response?.body?.cancel().catch(() => undefined)
			return next
		}
	} catch (error) {
		if (!response) throw error
	}
	if (response) return response
	throw new TypeError('Asset request interrupted')
}

async function serve(event: FetchEvent, formats: string[]) {
	const request = event.request
	// A browser may disable Cache Storage, evict files or run out of space.
	// An optimization must never turn a valid network response into an error.
	// User demand wins if it starts first. Otherwise reuse an in-flight
	// preload, so even a fast tap cannot cause two successful downloads.
	details.delete(request.url)
	const pending = warming.get(request.url)
	if (pending) {
		const response = await pending
		if (response) return response.clone()
	}
	const cache = await caches.open(current).catch(() => undefined)
	if (cache) {
		const hit = await cache.match(request).catch(() => undefined)
		if (hit && valid(hit, request, formats)) return hit
		if (hit) await cache.delete(request).catch(() => undefined)
	}
	const response = await loadAsset(request, formats)
	if (cache && valid(response, request, formats)) {
		event.waitUntil(cache.put(request, response.clone()).catch(() => undefined))
	}
	return response
}
// An unloading page can lose its response after the server has committed
// rotation. Finish the headers even if the client disappears. The next
// document waits for those headers and makes its *own* authenticated
// request. No response, account data or credential is shared or cached.
const rotationURL = new URL('api/v2/user/token/refresh', scope).href
let rotation: Promise<void> | undefined
function renew(event: FetchEvent) {
	const request = event.request
	const pending = rotation
	const response = (async () => {
		if (pending) await pending
		request.signal.throwIfAborted()
		return fetch(request, { cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(15000) })
	})()
	const finished = () => {
		if (rotation === complete) rotation = undefined
	}
	const complete = (rotation = response.then(finished, finished))
	event.waitUntil(complete)
	// A tab can disappear while holding the browser lock shared with .81.
	// Queue a successor, but never wait for the lock to start or respond to
	// the fetch: the caller normally holds it until it receives our response.
	if (worker.navigator.locks) {
		event.waitUntil(worker.navigator.locks.request('vikunja-token-refresh', () => complete).catch(() => {}))
	}
	event.respondWith(response)
}

worker.addEventListener('fetch', (event) => {
	const r = event.request
	if (
		r.method === 'POST' &&
		r.url === rotationURL &&
		r.credentials === 'same-origin' &&
		r.headers.get('x-astering-session') === 'renew' &&
		!r.headers.has('authorization') &&
		!r.body
	) {
		renew(event)
		return
	}
	if (
		r.method !== 'GET' ||
		r.mode === 'navigate' ||
		r.headers.has('authorization') ||
		r.headers.has('range') ||
		r.cache === 'reload' ||
		r.cache === 'no-store' ||
		r.cache === 'no-cache'
	)
		return
	const formats = allowed.get(r.url)
	if (formats) event.respondWith(serve(event, formats))
})
worker.addEventListener('activate', (event) => {
	event.waitUntil(
		(async () => {
			try {
				const owned = (name: string) =>
					name.startsWith(prefix) ||
					name.startsWith('vikunja-x-static:' + encodeURIComponent(scope) + ':') ||
					name === 'workbox-runtime-' + scope ||
					['v1', 'v2'].some((v) => name === 'workbox-precache-' + v + '-' + scope)
				const stale = (await caches.keys()).filter((name) => name !== current && owned(name))
				await Promise.allSettled(stale.map((name) => caches.delete(name)))
			} catch {
				/* Storage is optional. */
			}
			await worker.clients.claim()
		})(),
	)
})
worker.addEventListener('message', (event) => {
	if (event.origin !== worker.location.origin) return
	if (
		resume &&
		event.data === resume &&
		event.source &&
		'type' in event.source &&
		event.source.type === 'window'
	)
		event.waitUntil(worker.clients.claim())
	if (preparation && event.data === preparation) prepare(event)
	if (event.data === 'getVersion' && event.ports[0]) {
		const port = event.ports[0]
		if (rotation) {
			port.postMessage({ version: build.version, rotating: true })
			event.waitUntil(
				(async () => {
					// Another queued renewal may have become current in the meantime.
					while (rotation) await rotation
					port.postMessage({ rotating: false })
				})(),
			)
		} else port.postMessage({ version: build.version })
	}
	if (event.data === 'skipWaiting') event.waitUntil(worker.skipWaiting())
})
worker.addEventListener('notificationclick', (event) => {
	const raw: unknown = event.notification.data?.taskId
	event.notification.close()
	if (event.action !== '' && event.action !== 'show-task') return
	if (typeof raw !== 'string' && typeof raw !== 'number') return
	const id = String(raw)
	if (!/^[1-9]\d{0,15}$/.test(id) || !Number.isSafeInteger(Number(id))) return
	event.waitUntil(worker.clients.openWindow(new URL('tasks/' + id, scope).href))
})
