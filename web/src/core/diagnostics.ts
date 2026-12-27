// Browser reports contain one fixed category. Do not retain, stringify or
// forward the exception, including its message, stack, cause, file or URL.
export type ErrorClass = 'script' | 'type' | 'range' | 'reference' | 'syntax' | 'rejection'
function category(reason: unknown, rejection: boolean): ErrorClass | undefined {
	if (!(reason instanceof Error) || reason.name === 'AbortError') return
	if (reason instanceof TypeError) return 'type'
	if (reason instanceof SyntaxError) return 'syntax'
	if (reason instanceof RangeError) return 'range'
	if (reason instanceof ReferenceError) return 'reference'
	return rejection ? 'rejection' : 'script'
}

export function observeErrors(signal: AbortSignal, send: (kind: ErrorClass) => Promise<unknown>) {
	const seen = new Map<ErrorClass, number>()
	function accept(reason: unknown, rejection: boolean) {
		if (signal.aborted || navigator.onLine === false) return
		try {
			const kind = category(reason, rejection)
			const now = performance.now()
			if (!kind || (seen.get(kind) ?? -Infinity) + 60_000 > now) return
			seen.set(kind, now)
			void send(kind).catch(() => {})
		} catch {
			/* Reporting cannot itself produce an error loop. */
		}
	}
	window.addEventListener(
		'error',
		(e) => {
			if (!e.defaultPrevented && e.filename?.startsWith(location.origin + '/assets/')) accept(e.error, false)
		},
		{ signal },
	)
	window.addEventListener(
		'unhandledrejection',
		(e) => {
			if (!e.defaultPrevented) accept(e.reason, true)
		},
		{ signal },
	)
}
