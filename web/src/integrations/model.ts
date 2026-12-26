import type { BotUser, Webhook } from '@sdk/types.gen'
export type Bot = Required<
	Pick<BotUser, 'id' | 'bot_owner_id' | 'username' | 'name' | 'status' | 'created' | 'updated'>
>
export function username(name: string) {
	const slug = name.trim()
	const handle = slug.startsWith('bot-') ? slug : 'bot-' + slug
	return handle.length > 4 && [...handle].length <= 250 && !/[\s\p{C}]/u.test(handle) ? handle : ''
}
export function botRow(data: BotUser, user?: number): Bot | undefined {
	const { id, bot_owner_id, username, name, status, created, updated } = data
	if (
		!user ||
		!id ||
		id <= 0 ||
		!Number.isSafeInteger(id) ||
		id === user ||
		bot_owner_id !== user ||
		!username ||
		(status !== 0 && status !== 2)
	)
		return
	return {
		id,
		bot_owner_id,
		username,
		name: name ?? '',
		status,
		created: created ?? '',
		updated: updated ?? '',
	}
}
export function sameBot(a: Bot, b: Bot | undefined) {
	return (
		b?.id === a.id &&
		b.bot_owner_id === a.bot_owner_id &&
		b.name === a.name &&
		b.username === a.username &&
		b.status === a.status &&
		b.updated === a.updated
	)
}
export function events(input: readonly string[] | null | undefined) {
	return [...new Set((input || []).filter((e) => typeof e === 'string' && e && e === e.trim()))].sort()
}
export function target(input: string) {
	if (!input || /[\s\\#]/u.test(input) || !/^https?:\/\//i.test(input)) return
	try {
		const url = new URL(input)
		if (url.username || url.password || !url.hostname || !/^https?:$/.test(url.protocol)) return
		return {
			origin: url.origin,
			secure: url.protocol === 'https:',
			hidden: !!url.search || url.pathname !== '/',
		}
	} catch {
		return
	}
}
export type Hook = { id: number; events: string[]; url: string; author: string }
export function hookRow(data: Webhook, project?: number): Hook | undefined {
	if (!data.id || !Number.isSafeInteger(data.id) || data.id < 1 || (data.project_id || undefined) !== project)
		return
	return {
		id: data.id,
		events: events(data.events),
		url: data.target_url ?? '',
		author: data.created_by?.name || data.created_by?.username || '',
	}
}
export function origin(url: string) {
	const endpoint = target(url)
	return endpoint ? endpoint.origin + (endpoint.hidden ? '/…' : '') : '—'
}
export function delivery(set: string[], options: string[]) {
	const valid = new Set(options)
	return events(set).filter((key) => valid.has(key))
}
