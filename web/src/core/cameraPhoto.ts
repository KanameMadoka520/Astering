export const maxPhotoBytes = 30 * 1024 * 1024
export const cameraAccept = 'image/heic,image/heif,.heic,.heif'

// A hint for file choosers and existing records only. Never decode or submit
// a file to the photo converter based on the extension or MIME alone.
export function cameraHint(mime?: string | null, name?: string | null) {
	return (
		/^image\/hei[cf]$/i.test(mime ?? '') ||
		((!mime || mime === 'application/octet-stream') && /\.hei[cf]$/i.test(name ?? ''))
	)
}

export const photoHint = (file: File) => /^image\//i.test(file.type) || cameraHint(file.type, file.name)

// ISO BMFF ftyp contains a major brand, a minor version, and compatible
// brands. Match the server's 8 KiB prefix and reject AVIF and sequence
// brands even when they appear after a generic HEIF brand such as mif1.
function heicHeader(head: Uint8Array) {
	const code = (i: number) => String.fromCharCode(...head.subarray(i, i + 4))
	if (head.length < 16 || code(4) !== 'ftyp') return false
	const view = new DataView(head.buffer, head.byteOffset, head.byteLength)
	let size = view.getUint32(0)
	let offset = 8
	if (size === 1) {
		if (head.length < 24 || view.getUint32(8)) return false
		size = view.getUint32(12)
		offset = 16
	}
	if (size < offset + 8 || size > head.length || size % 4) return false
	let still = false
	for (let i = offset; i < size; i += 4) {
		if (i === offset + 4 && code(offset) !== 'mif3') continue
		const brand = code(i)
		if (/^(avif|avis|av01|msf1|hevc|hevx|hevm|hevs|mp41|mp42|qt  )$/.test(brand)) return false
		if (/^(heic|heix|heim|heis|heif|mif1|mif2)$/.test(brand)) still = true
	}
	return still
}

export async function isCameraPhoto(file: Blob) {
	return heicHeader(new Uint8Array(await file.slice(0, 8192).arrayBuffer()))
}

// Keep existing limits for non-image uploads, including large documents.
// Check the input before optional compression, even with no MIME from the OS.
export async function oversizedPhoto(file: File) {
	if (file.size <= maxPhotoBytes) return false
	if (/^image\//i.test(file.type)) return true
	const head = new Uint8Array(await file.slice(0, 8192).arrayBuffer())
	const tag = (i: number, s: string) => String.fromCharCode(...head.subarray(i, i + s.length)) === s
	return (
		heicHeader(head) ||
		tag(0, '\xff\xd8\xff') ||
		tag(0, '\x89PNG\r\n\x1a\n') ||
		tag(0, 'GIF89a') ||
		tag(0, 'GIF87a') ||
		(tag(0, 'RIFF') && tag(8, 'WEBP')) ||
		(tag(4, 'ftyp') && (tag(8, 'avif') || tag(8, 'avis')))
	)
}

export function photoLimitText(zh: boolean) {
	return zh ? '每张图片最多 30 MiB。' : 'Each image can be up to 30 MiB.'
}

export function cameraHelp(zh: boolean) {
	return zh
		? '支持 HEIC / HEIF 静态照片。浏览器无法读取时由本站转换为 JPEG。'
		: 'HEIC and HEIF still photos are supported. This site converts them to JPEG if your browser cannot read them.'
}

export function photoReadError(zh: boolean) {
	return zh
		? '无法读取这张照片。请使用 JPEG、PNG、WebP、GIF 或静态 HEIC / HEIF。'
		: 'Could not read this photo. Try a JPEG, PNG, WebP, GIF or HEIC / HEIF still image.'
}

// Image-only drop targets may receive a HEIC with no MIME or even no
// extension. The uploader checks these candidates before sending any bytes.
export function cameraCandidate(file: File) {
	return !file.type || file.type === 'application/octet-stream' || cameraHint(file.type)
}
