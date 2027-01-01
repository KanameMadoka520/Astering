import { beforeEach, expect, it, vi } from 'vitest'
import type { Session } from '../core/session'
import { legacyChatBytes, legacyChatFiles, legacyChatLink } from './legacyChat'

const { list, read } = vi.hoisted(() => ({ list: vi.fn(), read: vi.fn() }))
vi.mock('@sdk/sdk.gen', () => ({
	driveLegacyChat: list,
	tcyAiAttachmentsDownload: read,
}))

const item = {
	id: 'a'.repeat(64),
	conversation_id: '89154c67-cde2-43fa-83e4-d05a7162c297',
	name: 'Heron.png',
	mime: 'image/png',
	size: 4,
}
function fixture() {
	const owner = new AbortController()
	return {
		owner,
		session: {
			client: {},
			signal: owner.signal,
			check: () => owner.signal.throwIfAborted(),
		} as Session,
	}
}

beforeEach(() => {
	list.mockReset()
	read.mockReset()
})

it('lists old photo metadata on demand without retrieving image bodies', async () => {
	const { session } = fixture()
	const { signal } = new AbortController()
	const malformed = { ...item, conversation_id: '//external.test' }
	list.mockResolvedValue({ data: { files: [item, item, malformed], unavailable: 2 } })
	await expect(legacyChatFiles(session, signal)).resolves.toEqual({ files: [item], unavailable: 3 })
	expect(list).toHaveBeenCalledExactlyOnceWith({ client: session.client, signal, cache: 'no-store' })
	expect(read).not.toHaveBeenCalled()
	expect(legacyChatLink(item.conversation_id)).toBe('/ai?chat=' + item.conversation_id)
	expect(legacyChatLink(item.conversation_id + '\n')).toBeUndefined()
	expect(legacyChatLink(malformed.conversation_id)).toBeUndefined()
})

it('uses the original conversation authorization and ignores responses after logout', async () => {
	const { session, owner } = fixture()
	const { signal } = new AbortController()
	const blob = new Blob(['test'], { type: 'image/png' })
	read.mockResolvedValueOnce({ data: new Blob(['short?']) }).mockResolvedValueOnce({ data: blob })
	await expect(legacyChatBytes(session, item, signal)).rejects.toThrow('Invalid attachment')
	await expect(legacyChatBytes(session, item, signal)).resolves.toBe(blob)
	expect(read).toHaveBeenLastCalledWith({
		client: session.client,
		path: { id: item.conversation_id, file: item.id },
		signal,
		cache: 'no-store',
		parseAs: 'blob',
	})
	list.mockImplementationOnce(async () => {
		owner.abort()
		return { data: { files: [item], unavailable: 0 } }
	})
	await expect(legacyChatFiles(session, signal)).rejects.toMatchObject({ name: 'AbortError' })
	await expect(legacyChatBytes(session, item, signal)).rejects.toMatchObject({ name: 'AbortError' })
	expect(read).toHaveBeenCalledTimes(2)
})
