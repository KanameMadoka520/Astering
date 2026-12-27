/** Only capture a URL inserted by Vite synchronously while importing the
 * detail code. Never reconstruct asset names from a route or an error. */
export function detailAsset(links: HTMLCollectionOf<HTMLLinkElement>, from: number) {
	for (let i = from; i < links.length; i++) {
		const link = links[i]
		if (!link || !['modulepreload', 'preload'].includes(link.rel)) continue
		const url = new URL(link.href, location.href)
		if (
			url.origin === location.origin &&
			!url.username &&
			!url.password &&
			!url.search &&
			!url.hash &&
			/^\/assets\/DetailFields-[a-zA-Z0-9_-]{8,32}\.js$/.test(url.pathname)
		)
			return url.href
	}
}
export function chunkIssue(response: Response) {
	if (response.status === 401 || response.status === 403) return 'expired'
	if (response.status === 404 || response.status === 410) return 'missing'
	if (response.status !== 200) return 'offline'
	const mime = response.headers.get('Content-Type')?.split(';')[0]?.trim()
	if (!mime || !/^(?:text|application)\/(?:java|ecma)script$/i.test(mime)) return 'invalid'
}
export type ChunkIssue = ReturnType<typeof chunkIssue>

/** Drain the exact public asset without retaining an entire unexpected body.
 * The present entry chunk is below 50 KiB. Unexpected multi-megabyte
 * responses must never trigger an automatic reload loop. */
export async function inspectChunk(response: Response): Promise<ChunkIssue> {
	const issue = chunkIssue(response)
	const limit = 2 * 1024 * 1024
	if (issue || Number(response.headers.get('Content-Length')) > limit || !response.body) {
		await response.body?.cancel()
		return issue ?? 'invalid'
	}
	const reader = response.body.getReader()
	let n = 0
	try {
		while (true) {
			const { done, value } = await reader.read()
			if (done) return n ? undefined : 'invalid'
			n += value.byteLength
			if (n > limit) {
				await reader.cancel()
				return 'invalid'
			}
		}
	} finally {
		reader.releaseLock()
	}
}
