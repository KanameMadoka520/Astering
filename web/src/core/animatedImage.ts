const png = [137, 80, 78, 71, 13, 10, 26, 10]
const chunk = (data: Uint8Array, start: number, tag: string) =>
	[...tag].every((letter, index) => data[start + index] === letter.charCodeAt(0))

export const possibleAnimation = (file: Blob) => /^image\/(?:gif|a?png|webp)$/i.test(file.type)
export const rasterPreview = (data: unknown): data is Blob =>
	data instanceof Blob && data.size > 0 && /^image\/(?:jpeg|png|apng|gif|webp)$/i.test(data.type)

export async function keepAnimatedOriginal(file: Blob) {
	if (/^image\/(?:gif|apng)$/i.test(file.type)) return true
	try {
		const head = new Uint8Array(await file.slice(0, 21).arrayBuffer())
		if (chunk(head, 0, 'GIF87a') || chunk(head, 0, 'GIF89a')) return true
		if (chunk(head, 0, 'RIFF') && chunk(head, 8, 'WEBP') && chunk(head, 12, 'VP8X'))
			return (head[20] & 2) !== 0
		if (!png.every((byte, i) => head[i] === byte)) return false

		// APNG places its animation control before the first image data.
		// Skip payloads so large color profiles do not require large reads.
		let offset = png.length
		for (let examined = 0; examined < 64 && offset + 8 <= file.size; examined++) {
			const header = new DataView(await file.slice(offset, offset + 8).arrayBuffer())
			const name = header.getUint32(4)
			if (name === 0x6163544c) return true // acTL
			if (name === 0x49444154 || name === 0x49454e44) return false // IDAT or IEND
			offset += 12 + header.getUint32(0)
		}
		return offset + 8 <= file.size
	} catch {
		// Keep unreadable bytes intact for the upload path to report its error.
		return true
	}
}
