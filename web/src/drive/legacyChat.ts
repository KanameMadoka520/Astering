import { driveLegacyChat, tcyAiAttachmentsDownload } from '@sdk/sdk.gen'
import type { DriveLegacyChatPage } from '@sdk/types.gen'
import type { Session } from '../core/session'
import { positive } from './model'
import { guard } from './service'

export type LegacyPhoto = DriveLegacyChatPage['files'][number]

export function legacyChatLink(id: unknown) {
	const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/
	if (typeof id === 'string' && id.length === 36 && uuid.test(id)) return '/ai?chat=' + id
}

export async function legacyChatFiles(session: Session, signal: AbortSignal) {
	guard(session, signal)
	const { data } = await driveLegacyChat({ client: session.client, signal, cache: 'no-store' })
	guard(session, signal)
	if (!data || !Array.isArray(data.files)) throw new Error('Invalid attachment directory')
	const files: LegacyPhoto[] = []
	const known = new Set<string>()
	let unavailable = positive(data.unavailable) ? data.unavailable : 0
	for (const item of data.files) {
		if (
			!item ||
			typeof item.id !== 'string' ||
			item.id.length !== 64 ||
			!/^[0-9a-f]{64}$/.test(item.id) ||
			typeof item.conversation_id !== 'string' ||
			!legacyChatLink(item.conversation_id) ||
			typeof item.name !== 'string' ||
			typeof item.mime !== 'string' ||
			!positive(item.size)
		) {
			unavailable++
		} else if (!known.has(item.id)) {
			known.add(item.id)
			files.push(item)
		}
	}
	return { files, unavailable }
}

export async function legacyChatBytes(session: Session, item: LegacyPhoto, signal: AbortSignal) {
	guard(session, signal)
	const { data } = await tcyAiAttachmentsDownload({
		client: session.client,
		path: { id: item.conversation_id, file: item.id },
		signal,
		cache: 'no-store',
		parseAs: 'blob',
	})
	guard(session, signal)
	const bytes: unknown = data
	if (!(bytes instanceof Blob) || bytes.size !== item.size) throw new Error('Invalid attachment')
	return bytes
}
