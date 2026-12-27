import { positive, type Entry } from './model'

// Drive downloads can be application/octet-stream. Image rendering is opt-in,
// limited to raster types with matching metadata, size and file signature.
export function canOpen(item: Entry) {
	return (
		!item.purging &&
		positive(item.file.size) &&
		/^image\/(?:png|jpe?g|webp|gif|bmp)$/i.test(item.file.mime ?? '')
	)
}

export async function imageBytes(data: Blob, item: Entry) {
	const mime = item.file.mime?.toLowerCase().replace('image/jpg', 'image/jpeg')
	if (!canOpen(item) || !data.size || data.size !== item.file.size) throw new Error('Invalid image size')
	const head = new Uint8Array(await data.slice(0, 16).arrayBuffer())
	const has = (at: number, bytes: number[]) => bytes.every((v, i) => head[at + i] === v)
	const raster =
		(mime === 'image/png' && has(0, [137, 80, 78, 71, 13, 10, 26, 10])) ||
		(mime === 'image/jpeg' && has(0, [255, 216, 255])) ||
		(mime === 'image/webp' && has(0, [82, 73, 70, 70]) && has(8, [87, 69, 66, 80, 86, 80, 56])) ||
		(mime === 'image/gif' &&
			has(0, [71, 73, 70, 56]) &&
			(head[4] === 55 || head[4] === 57) &&
			head[5] === 97) ||
		(mime === 'image/bmp' && has(0, [66, 77]))
	if (!raster) throw new Error('Unsupported image')
	return data.slice(0, data.size, mime)
}

// Map a tap on a letterboxed image to the same pixel in the unscaled original.
export function focusOffset(point: number, viewport: number, shown: number, original: number) {
	if (original <= viewport || shown <= 0) return 0
	const anchor = (point - (viewport - shown) / 2) / shown
	return Math.max(0, Math.min(original - viewport, anchor * original - viewport / 2))
}
