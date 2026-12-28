import pdfMake from 'pdfmake/build/pdfmake'
import noto from '../../../frontend/public/fonts/NotoSansSC.ttf?url'
import type { Conversation } from '@sdk/types.gen'
import { documentDefinition, type ExportImages } from './pdf-document'

export type PdfRequest = { conversation: Conversation; images: ExportImages; zh: boolean }
export type PdfReply = { stage: 'layout' } | { file: Blob } | { error: 'limit' | 'failed' }
const channel = self as unknown as {
	onmessage: (event: MessageEvent<PdfRequest>) => void
	postMessage(reply: PdfReply): void
}

const fontName = 'NotoSansSC.ttf'
const fontSize = 17_772_300
const maxResultSize = 32 * 1024 * 1024

async function loadFont() {
	const response = await fetch(noto, { credentials: 'omit', mode: 'same-origin', redirect: 'error' })
	if (!response.ok || !response.body) throw new Error('font_unavailable')
	const reader = response.body.getReader()
	const bytes = new Uint8Array(fontSize)
	let offset = 0
	try {
		while (true) {
			const { value, done } = await reader.read()
			if (done) break
			if (offset + value.length > bytes.length) throw new Error('invalid_font_size')
			bytes.set(value, offset)
			offset += value.length
		}
		if (offset !== bytes.length) throw new Error('invalid_font_size')
	} finally {
		await reader.cancel().catch(() => undefined)
		reader.releaseLock()
	}
	return bytes
}

channel.onmessage = async ({ data }) => {
	try {
		const bytes = await loadFont()
		// PDFMake accepts byte buffers in the browser VFS. Its type package
		// declares the older base64-only form.
		const vfs = { [fontName]: { data: bytes } } as unknown as Parameters<
			typeof pdfMake.addVirtualFileSystem
		>[0]
		pdfMake.addVirtualFileSystem(vfs)
		// The bundled variable font's default axis is Thin (100). PDFMake
		// forwards [file, instance] to fontkit, also for non-collection fonts.
		const family = {
			normal: [fontName, 'Regular'],
			bold: [fontName, 'Bold'],
			italics: [fontName, 'Regular'],
			bolditalics: [fontName, 'Bold'],
		}
		pdfMake.addFonts({ NotoSansSC: family } as unknown as Parameters<typeof pdfMake.addFonts>[0])
		pdfMake.setUrlAccessPolicy(() => false)
		channel.postMessage({ stage: 'layout' })
		const file = await pdfMake
			.createPdf(documentDefinition(data.conversation, data.images, data.zh))
			.getBlob()
		if (file.size > maxResultSize) channel.postMessage({ error: 'limit' })
		else channel.postMessage({ file })
	} catch (error) {
		channel.postMessage({
			error: error instanceof RangeError && error.message === 'export_limit' ? 'limit' : 'failed',
		})
	}
}
