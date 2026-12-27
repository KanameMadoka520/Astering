// A page opted into the new bundle by loading its HTML. Don't reload other
// tabs, evict private query data or force a waiting worker to activate.
export function installWorker() {
	if (!import.meta.env.PROD || !window.isSecureContext || !('serviceWorker' in navigator)) return
	const register = () => {
		void navigator.serviceWorker.register('/sw.js', { scope: '/', updateViaCache: 'none' }).catch(() => {
			// The site and Android WebView work with HTTP caching alone.
		})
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
