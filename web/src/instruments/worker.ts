// A page opted into the new bundle by loading its HTML. Don't reload other
// tabs, evict private query data or force a waiting worker to activate.
export function installWorker() {
	if (!import.meta.env.PROD || !window.isSecureContext || !('serviceWorker' in navigator)) return
	const register = async () => {
		const sw = navigator.serviceWorker
		try {
			const registration = await sw.register('/sw.js', { scope: '/', updateViaCache: 'none' })
			const announce = () => document.dispatchEvent(new Event('astering:worker-changed'))
			const watch = () => {
				const worker = registration.installing
				if (worker) {
					const change = () => {
						if (worker.state !== 'installed' && worker.state !== 'redundant' && worker.state !== 'activated')
							return
						worker.removeEventListener('statechange', change)
						announce()
					}
					worker.addEventListener('statechange', change)
				}
				if (registration.waiting) announce()
			}
			registration.addEventListener('updatefound', watch)
			watch()
			// An installed worker can have a matching scope without controlling this
			// navigation. Only an already active copy of this bundle can reclaim it.
			const active = registration.active
			if (
				!sw.controller &&
				active?.state === 'activated' &&
				!registration.waiting &&
				!registration.installing
			) {
				const entry = /\/assets\/index-([a-zA-Z0-9_-]{8})\.js$/.exec(import.meta.url)
				if (entry) active.postMessage('astering:resume:' + entry[1])
			}
		} catch {
			// HTTP caching still works if browser storage is unavailable.
		}
	}
	if (document.readyState === 'complete') register()
	else window.addEventListener('load', register, { once: true })
}

// An explicit update request can arrive while a different tab is editing.
// Activating only changes the public cache. Other tabs keep their documents.
export async function waitingWorker() {
	if (!('serviceWorker' in navigator)) return
	let timer: number | undefined
	try {
		const registration = await Promise.race([
			navigator.serviceWorker.getRegistration('/'),
			new Promise<undefined>((resolve) => (timer = window.setTimeout(resolve, 1200))),
		])
		const worker = registration?.waiting
		if (worker?.state === 'installed' && worker.scriptURL === new URL('/sw.js', location.origin).href)
			return worker
	} catch {
		// Browser with storage disabled. Reload after checking drafts normally.
	} finally {
		clearTimeout(timer)
	}
}

// Only query the browser's real registration, never an object supplied by a
// DOM event. A waiting worker is allowed to activate solely by explicit click.
export function workerVersion(worker: ServiceWorker, signal: AbortSignal) {
	return new Promise<string | undefined>((resolve) => {
		if (signal.aborted || typeof MessageChannel === 'undefined') return resolve(undefined)
		const channel = new MessageChannel()
		const stop = () => finish()
		const timer = setTimeout(stop, 1200)
		function finish(version?: string) {
			clearTimeout(timer)
			signal.removeEventListener('abort', stop)
			channel.port1.close()
			resolve(version)
		}
		channel.port1.onmessage = ({ data }) =>
			finish(typeof data?.version === 'string' ? data.version : undefined)
		channel.port1.onmessageerror = stop
		signal.addEventListener('abort', stop, { once: true })
		try {
			worker.postMessage('getVersion', [channel.port2])
		} catch {
			finish()
		}
	})
}

// The old document must remain usable while the browser promotes the
// waiting worker. A successful postMessage alone says nothing about which
// worker will serve the next navigation.
export function activateWorker(worker: ServiceWorker, signal: AbortSignal) {
	return new Promise<boolean>((resolve) => {
		if (signal.aborted || worker.state !== 'installed') return resolve(false)
		const sw = navigator.serviceWorker
		const changed = () => {
			if (worker.state === 'redundant') finish(false)
			else if (sw.controller === worker) finish(true)
		}
		const stop = () => finish(false)
		const timer = setTimeout(stop, 6000)
		function finish(success: boolean) {
			clearTimeout(timer)
			signal.removeEventListener('abort', stop)
			sw.removeEventListener('controllerchange', changed)
			worker.removeEventListener('statechange', changed)
			resolve(success)
		}
		signal.addEventListener('abort', stop, { once: true })
		sw.addEventListener('controllerchange', changed)
		worker.addEventListener('statechange', changed)
		try {
			worker.postMessage('skipWaiting')
		} catch {
			stop()
		}
	})
}
