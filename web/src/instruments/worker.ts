// A page opted into the new bundle by loading its HTML. Don't reload other
// tabs, evict private query data or force a waiting worker to activate.
export function installWorker() {
	if (!import.meta.env.PROD || !window.isSecureContext || !('serviceWorker' in navigator)) return
	const register = async () => {
		const sw = navigator.serviceWorker
		try {
			const registration = await sw.register('/sw.js', { scope: '/', updateViaCache: 'none' })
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
	try {
		const registration = await navigator.serviceWorker.getRegistration('/')
		const worker = registration?.waiting
		if (worker?.scriptURL === new URL('/sw.js', location.origin).href) return worker
	} catch {
		// Browser with storage disabled. Reload after checking drafts normally.
	}
}
