import type { Conversation } from '@sdk/types.gen'
import { Failure, type Session } from '../core/session'
import { attachment, exportFile, verifyExportAccess } from './api'
import { isImage } from './format'
import { paperImage } from './pdf-images'
import type { ExportImages } from './pdf-document'
import type { PdfReply, PdfRequest } from './pdf-worker'

const maxTranscriptBytes = 4 * 1024 * 1024
const maxOriginalImageBytes = 32 * 1024 * 1024
const maxImageData = 16 * 1024 * 1024
const maxImages = 48

async function build(request: PdfRequest, signal: AbortSignal, layout: () => void): Promise<Blob> {
	signal.throwIfAborted()
	const worker = new Worker(new URL('./pdf-worker.ts', import.meta.url), { type: 'module' })
	let cancel: (() => void) | undefined
	try {
		return await new Promise<Blob>((resolve, reject) => {
			cancel = () => reject(signal.reason)
			signal.addEventListener('abort', cancel, { once: true })
			worker.onmessage = ({ data }: MessageEvent<PdfReply>) => {
				if ('stage' in data) layout()
				else if ('file' in data) resolve(data.file)
				else if (data.error === 'limit') reject(new RangeError('export_limit'))
				else reject(new Error('pdf_failed'))
			}
			worker.onerror = (error) => {
				error.preventDefault()
				reject(new Error('pdf_failed'))
			}
			worker.onmessageerror = () => reject(new Error('pdf_failed'))
			worker.postMessage(request)
		})
	} finally {
		if (cancel) signal.removeEventListener('abort', cancel)
		worker.terminate()
	}
}

export async function downloadPdf(
	session: Session,
	id: string,
	zh: boolean,
	signal: AbortSignal,
	report: (text: string) => void,
) {
	report(zh ? '正在读取会话…' : 'Reading conversation…')
	const saved = await exportFile(session, id, 'json', signal, () => {}, maxTranscriptBytes)
	const conversation = JSON.parse(await saved.text()) as Conversation
	signal.throwIfAborted()
	if (conversation.id !== id) throw new Error('conversation_mismatch')
	const files = [
		...(conversation.turns ?? []).flatMap((turn) => turn.attachments ?? []),
		...(conversation.draft_attachments ?? []),
	]
	const images: ExportImages = new Map()
	let originals = 0
	let encoded = 0
	let count = 0
	for (const file of files) {
		const key = file.id
		if (!key || file.missing || !isImage(file) || images.has(key)) continue
		const size = file.size ?? 0
		if (
			count >= maxImages ||
			size <= 0 ||
			originals + size > maxOriginalImageBytes ||
			encoded >= maxImageData
		) {
			images.set(key, 'limited')
			continue
		}
		report((zh ? '正在准备图片 ' : 'Preparing image ') + (count + 1))
		count++
		originals += size
		let bytes: Blob
		try {
			bytes = await attachment(session, id, file, signal)
		} catch (error) {
			if (!(error instanceof Failure) || error.status !== 404) throw error
			images.set(key, 'missing')
			continue
		}
		const image = await paperImage(bytes, file.mime ?? '', signal).catch(() => {
			signal.throwIfAborted()
			return undefined
		})
		if (!image) images.set(key, 'missing')
		else if (image === 'limited' || encoded + image.data.length > maxImageData) images.set(key, 'limited')
		else {
			images.set(key, image)
			encoded += image.data.length
		}
	}
	report(zh ? '正在加载 PDF 字体…' : 'Loading the PDF font…')
	const pdf = await build({ conversation, images, zh }, signal, () =>
		report(zh ? '正在排版 PDF…' : 'Preparing PDF…'),
	)
	await verifyExportAccess(session, id, signal)
	return pdf
}
