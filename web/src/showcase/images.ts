const max = 2 * 1024 * 1024
// No browser request for a local address, non-standard port or credentialed URL.
// These are external images, never application API calls or server-side fetches.
export function remoteImage(raw: string, host: string) {
	try {
		const u = new URL(raw)
		if (
			u.protocol !== 'https:' ||
			u.port ||
			u.username ||
			u.password ||
			u.hostname === host ||
			u.href.length > 2048
		)
			return
		if (
			!/^(?:[a-z0-9-]+\.)+[a-z]{2,63}$/.test(u.hostname) ||
			/\.(?:local|localhost|home|internal|lan|arpa|onion)$/.test(u.hostname)
		)
			return
		u.hash = ''
		return u.href
	} catch {
		return
	}
}
function encoding(type: string, b: Uint8Array) {
	const magic = String.fromCharCode(...b.subarray(0, 12))
	switch (type) {
		case 'image/png':
			return magic.startsWith('\x89PNG\r\n\x1a\n')
		case 'image/jpeg':
			return magic.startsWith('\xff\xd8\xff')
		case 'image/webp':
			return magic.startsWith('RIFF') && magic.slice(8) === 'WEBP'
		case 'image/gif':
			return /^GIF8[79]a/.test(magic)
		default:
			return false
	}
}
export function embeddedImage(src: string) {
	const header = /^data:(image\/(?:png|jpeg|gif|webp));base64,/i.exec(src)
	if (!header || src.length > 3 * 1024 * 1024) return false
	try {
		const bytes = Uint8Array.from(atob(src.slice(header[0].length, header[0].length + 16)), (s) =>
			s.charCodeAt(0),
		)
		return encoding(header[1].toLowerCase(), bytes)
	} catch {
		return false
	}
}
export const imageLimit = 6
export async function fetchImage(raw: string, signal: AbortSignal) {
	const url = remoteImage(raw, location.hostname)
	if (!url) throw new Error('Unsupported address')
	signal.throwIfAborted()
	const req = new AbortController()
	const cancel = () => req.abort()
	const timeout = setTimeout(cancel, 9000)
	signal.addEventListener('abort', cancel, { once: true })
	try {
		const response = await fetch(url, {
			credentials: 'omit',
			referrerPolicy: 'no-referrer',
			mode: 'cors',
			redirect: 'error',
			cache: 'no-store',
			signal: req.signal,
			headers: { Accept: 'image/png,image/webp,image/jpeg,image/gif' },
		})
		const type = response.headers.get('Content-Type')?.split(';')[0].trim().toLowerCase() ?? ''
		if (
			!response.ok ||
			!response.body ||
			!/^image\/(?:jpeg|png|gif|webp)$/.test(type) ||
			Number(response.headers.get('Content-Length')) > max
		)
			throw new Error('Unsupported image')
		const reader = response.body.getReader()
		const data = new Uint8Array(max)
		let length = 0
		while (true) {
			const { done, value } = await reader.read()
			if (done) break
			if (length + value.length > max) throw new Error('Image exceeds limit')
			data.set(value, length)
			length += value.length
		}
		req.signal.throwIfAborted()
		if (!encoding(type, data)) throw new Error('Unexpected image')
		const blob = new Blob([data.subarray(0, length)], { type })
		const src = await new Promise<string>((resolve, reject) => {
			const reader = new FileReader()
			reader.onload = () => resolve(String(reader.result))
			reader.onerror = () => reject(reader.error)
			reader.readAsDataURL(blob)
		})
		req.signal.throwIfAborted()
		const image = new Image()
		const clear = () => image.removeAttribute('src')
		req.signal.addEventListener('abort', clear, { once: true })
		try {
			image.src = src
			await image.decode()
			req.signal.throwIfAborted()
			return src
		} finally {
			req.signal.removeEventListener('abort', clear)
		}
	} finally {
		cancel()
		clearTimeout(timeout)
		signal.removeEventListener('abort', cancel)
	}
}
