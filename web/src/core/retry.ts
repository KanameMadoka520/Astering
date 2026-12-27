/** Translate the server's deadline to the local wall clock. Missing/invalid
 * headers leave the retry decision to the user; no deadline is fabricated. */
export function retryAt(headers: Headers, now = Date.now()) {
	const raw = headers.get('retry-after')?.trim()
	const reset = headers.get('x-ratelimit-reset')?.trim()
	const date = Date.parse(headers.get('date') ?? '')
	const server = Number.isFinite(date) ? date : now
	let ms: number
	if (raw && /^\d+$/.test(raw)) ms = Number(raw) * 1000
	else if (raw?.endsWith(' GMT')) ms = Date.parse(raw) - server
	else if (reset && /^\d+$/.test(reset)) ms = Number(reset) * 1000 - server
	else return
	return Number.isSafeInteger(ms) && ms > 0 && ms + now <= 8.64e15 ? now + ms : undefined
}

export function remaining(until: number, now = Date.now()) {
	return Math.max(0, Math.ceil((until - now) / 1000))
}
