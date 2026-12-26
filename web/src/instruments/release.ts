// The server version and the UI version can advance independently.
function parts(raw: string) {
	if (!raw || raw.length > 80) return
	const hit = /^v?(\d+)\.(\d+)\.(\d+)(?:-(dev|alpha|beta|rc|aster|tcymc)(?:\.(\d+))?)?$/.exec(raw)
	if (!hit) return
	const phase = hit[4] === 'tcymc' ? 'aster' : hit[4]
	const seq = [
		Number(hit[1]),
		Number(hit[2]),
		Number(hit[3]),
		['dev', 'alpha', 'beta', 'rc', 'aster', undefined].indexOf(phase),
		Number(hit[5] || 0),
	]
	if (seq.every(Number.isSafeInteger)) return seq
}
export function newer(current: string, next: unknown) {
	if (typeof next !== 'string') return false
	const a = parts(current),
		b = parts(next)
	if (!a || !b || b[3] < 3 || (a[3] === 5 && b[3] < 5)) return false
	for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return b[i] > a[i]
	return false
}

// A tiny public build marker emitted by Vite; never reuse an API client,
// authenticated request, stale service worker version or a GitHub release.
export async function published(current: string, cancel: AbortSignal) {
	const response = await fetch('/web-version.json', {
		signal: AbortSignal.any([cancel, AbortSignal.timeout(6000)]),
		credentials: 'omit',
		cache: 'no-store',
		redirect: 'error',
		referrerPolicy: 'no-referrer',
	})
	if (!response.ok || !/^application\/json(?:$|;)/i.test(response.headers.get('content-type') || '')) return
	const length = Number(response.headers.get('content-length'))
	if (length > 1024 || !response.body) return
	const reader = response.body.getReader()
	const bytes = new Uint8Array(1024)
	let pos = 0
	try {
		while (true) {
			const { done, value } = await reader.read()
			if (done) break
			if (value.byteLength + pos > bytes.length) return
			bytes.set(value, pos)
			pos += value.byteLength
		}
	} finally {
		await reader.cancel().catch(() => {})
	}
	const version = JSON.parse(new TextDecoder().decode(bytes.subarray(0, pos)))?.version
	return newer(current, version) ? (version as string) : undefined
}
