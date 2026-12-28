import type { NativeAndroidEvent } from './bridge'
/** Native clicks identify an entity, never a URL. User and session must still
 * own the active SPA. Server ACLs gate the resulting page load. */
export function destination(event: NativeAndroidEvent, user: number, sid: string, origin: string) {
	if (!sid || !Number.isSafeInteger(user) || user <= 0) return
	if (event.event !== 'openNote' && event.event !== 'openNotification') return
	if (
		event.sid !== sid ||
		event.user_id !== user ||
		(event.server_origin !== undefined && event.server_origin !== origin)
	)
		return
	if (event.event === 'openNote')
		return Number.isSafeInteger(event.note_id) && event.note_id > 0
			? '/notes/' + event.note_id + '?section=transcript'
			: undefined
	if (event.server_origin !== origin || !event.target || typeof event.target !== 'object') return
	const { kind, id } = event.target as Record<string, unknown>
	if (typeof id !== 'string') return
	if (kind === 'notifications' && id === '') return '/notifications'
	if (kind === 'automation' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(id))
		return '/automations/' + id
	if (!/^[1-9]\d{0,15}$/.test(id) || !Number.isSafeInteger(Number(id))) return
	if (kind === 'task') return '/tasks/' + id
	if (kind === 'project') return '/projects/' + id
}

export type DeviceIdentity = { id: number; sid: string; iat: number; exp: number }
/** Local ordering fence only. Native verifies the server session separately. */
export function identity(raw: unknown): DeviceIdentity | undefined {
	if (typeof raw !== 'string' || raw.length > 16384) return
	try {
		const parts = raw.split('.')
		if (parts.length !== 3 || !parts[0] || !parts[2]) return
		const { id, sid, iat, exp, type } = JSON.parse(atob(parts[1].replace(/-/g, '+').replace(/_/g, '/')))
		if (
			type !== 1 ||
			!Number.isSafeInteger(id) ||
			id <= 0 ||
			typeof sid !== 'string' ||
			!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(sid) ||
			!Number.isSafeInteger(iat) ||
			iat <= 0 ||
			!Number.isSafeInteger(exp) ||
			exp <= iat
		)
			return
		return { id, sid, iat, exp }
	} catch {
		return
	}
}
export function accepts(current: DeviceIdentity, next: DeviceIdentity) {
	return (
		current.id === next.id && current.sid === next.sid && next.iat >= current.iat && next.exp >= current.exp
	)
}
