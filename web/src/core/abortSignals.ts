// Older Android WebViews have AbortSignal.timeout, reason and throwIfAborted,
// but no AbortSignal.any. Use the same cancellation contract for authentication,
// navigation, recordings and file transfers. Never replace a native implementation.
export function installSignalAny() {
	if (typeof AbortSignal.any === 'function') return

	// A session can last for days. Its listener must not keep an abandoned
	// request alive until logout. The result owns the controller, not its inputs.
	const controllers = new WeakMap<AbortSignal, AbortController>()
	const retired = new FinalizationRegistry<() => void>((unlink) => unlink())
	function listen(inputs: AbortSignal[], result: WeakRef<AbortController>) {
		const unlink = () => {
			for (const source of inputs) source.removeEventListener('abort', propagate)
		}
		function propagate(this: AbortSignal) {
			if (!this.aborted) return
			unlink()
			const target = result.deref()
			if (target) {
				retired.unregister(target.signal)
				target.abort(this.reason)
			}
		}
		for (const source of inputs) source.addEventListener('abort', propagate)
		return unlink
	}
	function any(signals: AbortSignal[]) {
		const inputs = Array.from(new Set(signals))
		const first = inputs.find((signal) => signal.aborted)
		if (first) return AbortSignal.abort(first.reason)
		const target = new AbortController()
		if (inputs.length) {
			controllers.set(target.signal, target)
			retired.register(target.signal, listen(inputs, new WeakRef(target)), target.signal)
		}
		return target.signal
	}
	Object.defineProperty(AbortSignal, 'any', { configurable: true, writable: true, value: any })
}
