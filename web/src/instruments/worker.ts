// Only the already active copy of this exact bundle may reclaim a navigation.
// The worker validates the build hash before claiming clients.
function reclaim(sw: ServiceWorkerContainer, registration?: ServiceWorkerRegistration) {
	const active = registration?.active
	if (
		!registration ||
		sw.controller ||
		active?.state !== 'activated' ||
		active.scriptURL !== new URL('/sw.js', location.origin).href ||
		registration.waiting ||
		registration.installing
	)
		return false
	const entry = /\/assets\/index-([a-zA-Z0-9_-]{8})\.js$/.exec(import.meta.url)
	if (!entry) return false
	active.postMessage('astering:resume:' + entry[1])
	return true
}

// Firefox can begin restoring a page before attaching its active worker.
// Check local registration only. No installation, network probe, or extra
// delay on first use, controlled pages or browsers without worker storage.
export async function resumeWorker(signal?: AbortSignal) {
	if (!import.meta.env.PROD || !window.isSecureContext || !('serviceWorker' in navigator)) return
	try {
		const sw = navigator.serviceWorker
		if (sw.controller || signal?.aborted) return sw.controller
		return await new Promise<ServiceWorker | null>((resolve) => {
			let done = false
			let active: ServiceWorker | null = null
			const timer = setTimeout(finish, 340)
			function finish() {
				done = true
				clearTimeout(timer)
				signal?.removeEventListener('abort', finish)
				sw.removeEventListener('controllerchange', finish)
				resolve(sw.controller ?? active)
			}
			signal?.addEventListener('abort', finish, { once: true })
			sw.addEventListener('controllerchange', finish, { once: true })
			sw.getRegistration('/')
				.then((reg) => {
					if (done) return
					if (reg?.active?.state === 'activated') active = reg.active
					if (!reclaim(sw, reg)) finish()
				})
				.catch(finish)
		})
	} catch {
		// Storage disabled. Use the normal direct request.
	}
}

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
			reclaim(sw, registration)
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
	return inspectWorker(worker, signal, false)
}

// Other tabs, including old clients, can already be queued for the login
// lock when an unloading document disappears. Only cookie writers need this
// second check. A worker from an older build answers with the version alone.
export async function beforeAccountChange(signal: AbortSignal) {
	if (!import.meta.env.PROD || !window.isSecureContext || !('serviceWorker' in navigator)) return
	const worker = await resumeWorker(signal)
	if (worker?.scriptURL === new URL('/sw.js', location.origin).href) await inspectWorker(worker, signal, true)
}

function inspectWorker(worker: ServiceWorker, signal: AbortSignal, waitForRotation: boolean) {
	return new Promise<string | undefined>((resolve, reject) => {
		if (signal.aborted) return resolve(undefined)
		if (typeof MessageChannel === 'undefined') {
			if (waitForRotation) return reject(new DOMException('Session check unavailable', 'NetworkError'))
			return resolve(undefined)
		}
		const channel = new MessageChannel()
		const stop = () => finish()
		let pending = false
		let timer = setTimeout(stop, waitForRotation ? 3000 : 1200)
		function finish(version?: string, confirmed = false) {
			clearTimeout(timer)
			signal.removeEventListener('abort', stop)
			channel.port1.close()
			if (waitForRotation && signal.aborted) reject(signal.reason)
			else if (waitForRotation && (!confirmed || pending))
				reject(new DOMException('Session update interrupted', 'NetworkError'))
			else resolve(version)
		}
		channel.port1.onmessage = ({ data }) => {
			if (waitForRotation && data?.rotating === true && !pending) {
				pending = true
				clearTimeout(timer)
				timer = setTimeout(stop, 16000)
				return
			}
			const version = typeof data?.version === 'string' ? data.version : undefined
			const settled = pending && data?.rotating === false
			if (settled) pending = false
			finish(version, settled || !!version)
		}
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
