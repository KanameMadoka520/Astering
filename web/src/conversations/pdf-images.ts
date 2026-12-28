const maxPixels = 16_000_000
const maxSide = 1600
const maxHeaderBytes = 128 * 1024
export type PaperImage = { data: string; width: number; height: number }

function jpegSize(header: DataView): [number, number] | undefined {
	if (header.getUint16(0) !== 0xffd8) return
	let offset = 2
	while (offset + 9 <= header.byteLength && header.getUint8(offset++) === 0xff) {
		const marker = header.getUint8(offset++)
		if (marker === 0xff) {
			offset--
			continue
		}
		if (marker === 0xda || marker === 0xd9) return
		const length = header.getUint16(offset)
		if (length < 2) return
		if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker) && length >= 8)
			return [header.getUint16(offset + 5), header.getUint16(offset + 3)]
		offset += length
	}
}

function webpSize(header: DataView): [number, number] | undefined {
	if (header.getUint32(0) !== 0x52494646 || header.getUint32(8) !== 0x57454250) return
	const three = (at: number) => header.getUint8(at) + (header.getUint16(at + 1, true) << 8)
	switch (header.getUint32(12)) {
		case 0x56503858: // VP8X
			return [three(24) + 1, three(27) + 1]
		case 0x5650384c: {
			// VP8L
			const dimensions = header.getUint32(21, true)
			return [(dimensions & 0x3fff) + 1, ((dimensions >>> 14) & 0x3fff) + 1]
		}
		case 0x56503820: // VP8
			return [header.getUint16(26, true) & 0x3fff, header.getUint16(28, true) & 0x3fff]
	}
}

// Check dimensions before handing untrusted compressed bytes to the browser decoder.
export async function paperImage(blob: Blob, mime: string, signal: AbortSignal) {
	const header = new DataView(await blob.slice(0, maxHeaderBytes).arrayBuffer())
	signal.throwIfAborted()
	if (header.byteLength < 30) return
	let size: [number, number] | undefined
	switch (mime.toLowerCase()) {
		case 'image/png':
			if (header.getUint32(0) === 0x89504e47 && header.getUint32(12) === 0x49484452)
				size = [header.getUint32(16), header.getUint32(20)]
			break
		case 'image/gif':
			if (header.getUint32(0) === 0x47494638) size = [header.getUint16(6, true), header.getUint16(8, true)]
			break
		case 'image/jpeg':
			size = jpegSize(header)
			break
		case 'image/webp':
			size = webpSize(header)
	}
	if (!size?.[0] || !size[1]) return
	if (size[0] * size[1] > maxPixels) return 'limited' as const
	const bitmap = await createImageBitmap(blob)
	try {
		signal.throwIfAborted()
		if (bitmap.width * bitmap.height > maxPixels) return 'limited' as const
		const scale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height))
		const canvas = document.createElement('canvas')
		canvas.width = Math.max(1, Math.round(bitmap.width * scale))
		canvas.height = Math.max(1, Math.round(bitmap.height * scale))
		try {
			const context = canvas.getContext('2d', { alpha: false })
			if (!context) return
			context.fillStyle = '#fff'
			context.fillRect(0, 0, canvas.width, canvas.height)
			context.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
			const data = canvas.toDataURL('image/jpeg', 0.82)
			if (data.startsWith('data:image/jpeg;base64,'))
				return { data, width: canvas.width, height: canvas.height }
		} finally {
			canvas.width = canvas.height = 0
		}
	} finally {
		bitmap.close()
	}
}
