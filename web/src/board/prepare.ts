type Link = { saveData?: boolean; effectiveType?: string }
export function allowPreparation(connection: Link | undefined) {
	return !connection?.saveData && !['2g', 'slow-2g'].includes(connection?.effectiveType ?? '')
}

/** Only an actual, hashed board chunk may ask its controlling worker for the
 * public code. No account, task identifier, viewer URL or candidate resource
 * URL crosses this channel. Wait for paint and an idle opportunity. */
export function prepareBoard(code: string, active: () => boolean, signal: AbortSignal) {
	if (!import.meta.env.PROD || signal.aborted || !('serviceWorker' in navigator)) return
	const board = new URL(code)
	if (board.origin !== location.origin || board.search || board.hash) return
	const fingerprint = /\/assets\/Board-([a-zA-Z0-9_-]{8})\.js$/.exec(board.pathname)?.[1]
	if (!fingerprint) return
	const expected = new URL('../sw.js', board).href
	let workers: ServiceWorkerContainer
	try {
		workers = navigator.serviceWorker
	} catch {
		return
	}
	let scheduled = false,
		sent = false,
		frame = 0,
		idle = 0,
		timer = 0
	const allowed = () =>
		!signal.aborted &&
		!document.hidden &&
		navigator.onLine &&
		allowPreparation((navigator as Navigator & { connection?: Link }).connection)
	function send() {
		scheduled = false
		if (!sent && allowed() && active() && workers.controller?.scriptURL === expected) {
			sent = true
			try {
				workers.controller.postMessage('astering:board:' + fingerprint)
			} catch {
				/* Optional. The ordinary module load stays available. */
			}
		}
	}
	function schedule() {
		if (sent || scheduled || !allowed() || !workers.controller) return
		scheduled = true
		frame = requestAnimationFrame(() => {
			frame = requestAnimationFrame(() => {
				if (typeof requestIdleCallback === 'function') idle = requestIdleCallback(send)
				else timer = window.setTimeout(send, 80)
			})
		})
	}
	workers.addEventListener('controllerchange', schedule, { signal })
	document.addEventListener('visibilitychange', schedule, { signal })
	signal.addEventListener(
		'abort',
		() => {
			cancelAnimationFrame(frame)
			clearTimeout(timer)
			if (idle) cancelIdleCallback(idle)
		},
		{ once: true },
	)
	schedule()
}
