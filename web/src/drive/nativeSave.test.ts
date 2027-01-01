import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const native = vi.hoisted(() => ({ info: vi.fn(), request: vi.fn() }))
vi.mock('../native/bridge', () => ({
	getNativeAndroidClientInfo: native.info,
	requestNativeAndroid: native.request,
}))
import { saveNativeBlob } from './nativeSave'

beforeEach(() => {
	vi.stubGlobal('location', new URL('https://lab.invalid/tasks/3'))
	native.info.mockReset()
	native.request.mockReset()
})
afterEach(() => vi.unstubAllGlobals())

it('declines saving when the older client lacks the capability', async () => {
	native.info.mockResolvedValue({ capabilities: {} })
	const signal = new AbortController().signal
	await expect(saveNativeBlob(new Blob(['x']), 'notes.txt', signal)).resolves.toBe('unavailable')
	expect(native.request).not.toHaveBeenCalled()
})

it('writes only ordered, acknowledged chunks and passes neither a URL nor account credentials', async () => {
	native.info.mockResolvedValue({ capabilities: { saveDocument: true } })
	const original = Uint8Array.from({ length: 12 * 1024 + 19 }, (_, i) => i % 253)
	const received: number[] = []
	let transfer: string
	native.request.mockImplementation(async (action, data) => {
		if (action === 'saveDocumentStart') {
			transfer = data.transfer_id
			expect(transfer).toMatch(/^[a-f0-9-]{36}$/)
			expect(data).toEqual({ transfer_id: transfer, name: 'task_file.zip', size: original.length })
		} else if (action === 'saveDocumentChunk') {
			expect(data).toEqual({ transfer_id: transfer, offset: received.length, data: expect.any(String) })
			const fragment = atob(data.data)
			expect(fragment.length).toBeLessThanOrEqual(12 * 1024)
			for (const byte of fragment) received.push(byte.charCodeAt(0))
		} else {
			expect(action).toBe('saveDocumentFinish')
			expect(data).toEqual({ transfer_id: transfer })
		}
		return { written: received.length }
	})
	const progress = vi.fn()
	await expect(
		saveNativeBlob(new Blob([original]), 'task/file.zip', new AbortController().signal, progress),
	).resolves.toBe('saved')
	expect(Uint8Array.from(received)).toEqual(original)
	expect(progress.mock.calls).toEqual([
		[12 * 1024, original.length],
		[original.length, original.length],
	])
	expect(native.request.mock.calls.map(([action]) => action)).toEqual([
		'saveDocumentStart',
		'saveDocumentChunk',
		'saveDocumentChunk',
		'saveDocumentFinish',
	])
})

it('cancels a failed receipt and never falls back to another save flow', async () => {
	native.info.mockResolvedValue({ capabilities: { saveDocument: true } })
	native.request.mockResolvedValue({ written: 0 })
	await expect(saveNativeBlob(new Blob(['x']), 'notes.txt', new AbortController().signal)).rejects.toThrow(
		'native_save_receipt',
	)
	expect(native.request.mock.calls.map(([action]) => action)).toEqual([
		'saveDocumentStart',
		'saveDocumentChunk',
		'saveDocumentCancel',
	])
})

it('does not send bytes picked for another route or after account cancellation', async () => {
	native.info.mockResolvedValue({ capabilities: { saveDocument: true } })
	const scope = new AbortController()
	native.request.mockImplementationOnce(async () => {
		location.pathname = '/tasks/6'
		scope.abort(new Error('session_changed'))
		return { written: 0 }
	})
	native.request.mockResolvedValue({ written: 0 })
	await expect(saveNativeBlob(new Blob(['x']), 'notes.txt', scope.signal)).rejects.toThrow('session_changed')
	expect(native.request.mock.calls.map(([action]) => action)).toEqual([
		'saveDocumentStart',
		'saveDocumentCancel',
	])
})

it('does not retry a cancelled system save as a browser download', async () => {
	native.info.mockResolvedValue({ capabilities: { saveDocument: true } })
	native.request.mockRejectedValueOnce(new Error('cancelled')).mockResolvedValueOnce({ written: 0 })
	await expect(saveNativeBlob(new Blob(['x']), 'notes.txt', new AbortController().signal)).resolves.toBe(
		'cancelled',
	)
	expect(native.request.mock.calls.map(([action]) => action)).toEqual([
		'saveDocumentStart',
		'saveDocumentCancel',
	])
})
