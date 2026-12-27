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
		!directives.some((d) => /^(?:private|no-store|no-cache)(?:\s*=|$)/.test(d)) &&
		vary.every((name) => !name || name === 'accept-encoding') &&
		!response.headers.has('content-range')
	)
}

async function serve(event: FetchEvent, formats: string[]) {
	const request = event.request
	// A browser may disable Cache Storage, evict files or run out of space.
	// An optimization must never turn a valid network response into an error.
	const cache = await caches.open(current).catch(() => undefined)
	if (cache) {
		const hit = await cache.match(request).catch(() => undefined)
		if (hit && valid(hit, request, formats)) return hit
	}
	const response = await fetch(request)
	if (cache && valid(response, request, formats)) {
		event.waitUntil(cache.put(request, response.clone()).catch(() => undefined))
	}
	return response
}
worker.addEventListener('fetch', (event) => {
	const r = event.request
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
	if (event.data === 'getVersion') event.ports[0]?.postMessage({ version: build.version })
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
