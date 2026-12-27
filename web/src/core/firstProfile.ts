// Wrap the fetch call only. The SDK handles HTTP errors, decoding and schema
// validation outside this boundary. Those failures must never trigger retries.
export async function firstProfile(
	read: () => Promise<Response>,
	signal: AbortSignal,
	unchanged: () => boolean,
) {
	signal.throwIfAborted()
	try {
		return await read()
	} catch (error) {
		signal.throwIfAborted()
		if (!(error instanceof TypeError) || !unchanged()) throw error
	}
	await new Promise<void>((resolve, reject) => {
		const timer = setTimeout(() => {
			signal.removeEventListener('abort', stop)
			resolve()
		}, 180)
		function stop() {
			clearTimeout(timer)
			reject(signal.reason)
		}
		signal.addEventListener('abort', stop, { once: true })
	})
	signal.throwIfAborted()
	if (!unchanged()) throw new DOMException('Session changed', 'AbortError')
	return read()
}
