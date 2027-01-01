import { getNativeAndroidClientInfo, requestNativeAndroid } from '../native/bridge'
import { safeName } from './model'

// Match Android's per-message limit. There is only one unacknowledged
// chunk and no full-file base64 copy.
const chunkBytes = 12 * 1024
const BROWSER_LIMIT = 512 * 1024 * 1024
const pickerTimeout = 180_000
const writeTimeout = 30_000

type Outcome = 'saved' | 'cancelled' | 'unavailable'
type Receipt = { written?: number }

function base64(bytes: Uint8Array) {
	let value = ''
	for (const byte of bytes) value += String.fromCharCode(byte)
	return btoa(value)
}

function verified(receipt: Receipt, written: number) {
	if (receipt?.written !== written) throw new Error('native_save_receipt')
}

/** Save a previously authorized Blob. No URL, cookie or token goes to Android. */
export async function saveNativeBlob(
	data: Blob,
	name: string,
	signal: AbortSignal,
	progress?: (saved: number, total: number) => void,
): Promise<Outcome> {
	signal.throwIfAborted()
	const documentURL = location.href
	const info = await getNativeAndroidClientInfo()
	signal.throwIfAborted()
	if (location.href !== documentURL) throw new Error('session_changed')
	if (!info?.capabilities.saveDocument) return 'unavailable'
	if (!(data instanceof Blob) || !Number.isSafeInteger(data.size) || data.size > BROWSER_LIMIT)
		throw new Error('native_file_limit')
	const transfer_id = crypto.randomUUID()
	let started = false
	let finished = false
	const cancel = () => {
		if (!started || finished) return
		started = false
		void requestNativeAndroid('saveDocumentCancel', { transfer_id }, 4000).catch(() => undefined)
	}
	signal.addEventListener('abort', cancel, { once: true })
	function current() {
		signal.throwIfAborted()
		if (location.href !== documentURL) throw new Error('session_changed')
	}
	try {
		started = true
		const begin = await requestNativeAndroid<Receipt>(
			'saveDocumentStart',
			{ transfer_id, name: safeName(name), size: data.size },
			pickerTimeout,
			signal,
		)
		current()
		verified(begin, 0)
		let offset = 0
		while (offset < data.size) {
			const buffer = await data.slice(offset, offset + chunkBytes).arrayBuffer()
			current()
			const receipt = await requestNativeAndroid<Receipt>(
				'saveDocumentChunk',
				{ transfer_id, offset, data: base64(new Uint8Array(buffer)) },
				writeTimeout,
				signal,
			)
			current()
			offset += buffer.byteLength
			verified(receipt, offset)
			progress?.(offset, data.size)
		}
		const finish = await requestNativeAndroid<Receipt>(
			'saveDocumentFinish',
			{ transfer_id },
			writeTimeout,
			signal,
		)
		current()
		verified(finish, data.size)
		finished = true
		return 'saved'
	} catch (error) {
		if (!signal.aborted && error instanceof Error && error.message === 'cancelled') return 'cancelled'
		throw error
	} finally {
		signal.removeEventListener('abort', cancel)
		cancel()
	}
}
