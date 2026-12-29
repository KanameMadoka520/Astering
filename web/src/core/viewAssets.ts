const filePattern = /^[\w.-]+-[\w-]{8}\.(?:js|css)$/
const maxFiles = 24
const maxBytes = 8 * 1024 * 1024
const batchSize = 4
const timeout = 5000

export function staticPath(value: string) {
	try {
		const url = new URL(value, location.origin)
		if (
			url.origin === location.origin &&
			!url.search &&
			!url.hash &&
			url.pathname.startsWith('/assets/') &&
			filePattern.test(url.pathname.slice(8))
		)
			return url.pathname
	} catch {
		/* An invalid URL cannot name a build asset. */
	}
}

export function publicViewAssets(views: string, extra: string) {
	const entries = views.split(' ').map((entry) => entry.split('=')[1])
	const files = [...entries, ...extra.split(' ')]
	return new Set(files.filter((file) => file && filePattern.test(file)).map((file) => '/assets/' + file))
}

export async function viewPageReachable(signal: AbortSignal) {
	try {
		const response = await fetch('/', {
			method: 'HEAD',
			signal: AbortSignal.any([signal, AbortSignal.timeout(3500)]),
			credentials: 'omit',
			redirect: 'error',
			cache: 'no-store',
			referrerPolicy: 'no-referrer',
		})
		return response.status === 200 && /^text\/html(?:;|$)/i.test(response.headers.get('content-type') ?? '')
	} catch {
		return false
	}
}

function publicResponse(response: Response, url: string) {
	const directives =
		response.headers
			.get('cache-control')
			?.toLowerCase()
			.split(/\s*,\s*/) ?? []
	const vary =
		response.headers
			.get('vary')
			?.toLowerCase()
			.split(/\s*,\s*/) ?? []
	const type = response.headers.get('content-type')?.split(';', 1)[0].trim().toLowerCase()
	const expected = url.endsWith('.css') ? ['text/css'] : ['application/javascript', 'text/javascript']
	return (
		response.status === 200 &&
		response.type === 'basic' &&
		response.url === url &&
		!response.redirected &&
		!!type &&
		expected.includes(type) &&
		directives.includes('public') &&
		directives.includes('immutable') &&
		!directives.some((value) => /^(?:no-store|private|no-cache)(?:\s*=|$)/.test(value)) &&
		vary.every((value) => !value || value === 'accept-encoding') &&
		!response.headers.has('content-range')
	)
}

export async function refillViewAssets(
	paths: string[],
	signal: AbortSignal,
	eligible: (path: string) => boolean,
): Promise<string[]> {
	if (signal.aborted || !paths.length) return []
	const work = new AbortController()
	const stop = setTimeout(() => work.abort(), timeout)
	const scoped = AbortSignal.any([signal, work.signal])
	const restored: string[] = []
	let remaining = maxBytes
	async function refill(path: string) {
		if (scoped.aborted || !eligible(path)) return
		try {
			const url = location.origin + path
			const response = await fetch(url, {
				method: 'GET',
				cache: 'reload',
				mode: 'same-origin',
				credentials: 'omit',
				redirect: 'error',
				referrerPolicy: 'no-referrer',
				signal: scoped,
			})
			const length = Number(response.headers.get('content-length'))
			if (!publicResponse(response, url) || !response.body || length > remaining) {
				void response.body?.cancel().catch(() => undefined)
				work.abort()
				return
			}
			const reader = response.body.getReader()
			let size = 0
			try {
				while (!scoped.aborted) {
					const { done, value } = await reader.read()
					if (done) {
						if (size) restored.push(path)
						return
					}
					size += value.byteLength
					remaining -= value.byteLength
					if (remaining < 0) work.abort()
				}
			} finally {
				reader.releaseLock()
			}
		} catch {
			work.abort()
		}
	}
	try {
		const selected = paths.slice(0, maxFiles)
		for (let start = 0; start < selected.length && !scoped.aborted; start += batchSize)
			await Promise.all(selected.slice(start, start + batchSize).map(refill))
		return restored
	} finally {
		clearTimeout(stop)
	}
}
