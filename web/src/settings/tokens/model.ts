import type { ApiToken, Token, TokenRoutesResponses, ApiTokenWritable } from '@sdk/types.gen'
import type { Clock } from '../../views/schedule'
export type Choice = { group: string; key: string; name: string; method: string; path: string }
type Permission = NonNullable<ApiTokenWritable['permissions']>
export type Listing = Omit<ApiToken, 'token' | '$schema'>
const valid = /^[a-zA-Z0-9][a-zA-Z0-9_-]*$/
export function catalog(source: TokenRoutesResponses[200]) {
	const rows: Choice[] = []
	for (const [group, actions] of Object.entries(source)) {
		if (!valid.test(group) || !actions || typeof actions !== 'object') continue
		for (const [name, route] of Object.entries(actions)) {
			if (!valid.test(name) || !route?.method || !route.path) continue
			rows.push({
				group,
				name,
				key: group + ':' + name,
				method: route.method.toUpperCase(),
				path: route.path,
			})
		}
	}
	return rows.sort((a, b) => a.key.localeCompare(b.key))
}
export function hint(raw: string, rows: Choice[]) {
	const request = new Set(
		raw
			.split(',')
			.map((p) => p.trim().replace(/\s*:\s*/g, ':'))
			.filter(Boolean),
	)
	const selected = rows.filter((r) => request.has(r.key)).map((r) => r.key)
	return { selected, unknown: request.size - selected.length }
}
export const templates = ['readOnly', 'tasks', 'projects', 'feed', 'fullAccess', 'none'] as const
export function preset(target: (typeof templates)[number], rows: Choice[]) {
	return rows
		.filter(({ group: g, name: n }) => {
			const read = n === 'read_one' || n === 'read_all'
			switch (target) {
				case 'feed':
					return g === 'feeds' && n === 'access'
				case 'readOnly':
					return read
				case 'tasks':
					return (
						[
							'tasks',
							'tasks_attachments',
							'tasks_assignees',
							'tasks_labels',
							'tasks_comments',
							'tasks_relations',
						].includes(g) ||
						(g === 'labels' && (read || n === 'create')) ||
						(g === 'projects' && (read || n === 'views_buckets_tasks_update')) ||
						(read && ['projects_views', 'projects_views_tasks'].includes(g))
					)
				case 'projects':
					return (
						[
							'projects',
							'projects_views',
							'projects_teams',
							'projects_users',
							'projects_shares',
							'projects_webhooks',
							'projects_buckets',
							'projects_views_tasks',
						].includes(g) ||
						(read && ['tasks', 'teams'].includes(g))
					)
				case 'fullAccess':
					return true
				default:
					return false
			}
		})
		.map((r) => r.key)
}
export function permissions(rows: Choice[], selected: string[]) {
	const groups = new Map<string, string[]>(),
		keys = new Set(selected)
	for (const row of rows)
		if (keys.has(row.key)) {
			const bucket = groups.get(row.group) ?? []
			bucket.push(row.name)
			groups.set(row.group, bucket)
		}
	return Object.fromEntries(groups)
}
export function expiry(clock: Clock, days: string, custom: string, now = Date.now()) {
	if (days === 'custom') {
		const value = clock.utc(custom)
		if (value && Date.parse(value) > now) return value
	} else if (['30', '60', '90'].includes(days)) return new Date(now + Number(days) * 86400000).toISOString()
}
export function listing(token: ApiToken | Token): Listing {
	const { id, created } = token
	// Explicit public fields only. Never preserve secrets in the query cache.
	if ('title' in token)
		return {
			id,
			created,
			title: token.title,
			owner_id: token.owner_id,
			permissions: token.permissions,
			expires_at: token.expires_at,
		}
	return { id, created }
}
export function scopes(value: Permission = {}) {
	return Object.entries(value).flatMap(([g, actions]) => (actions ?? []).map((name) => g + ':' + name))
}
export function caldav(origin: string, configured?: string, username?: string) {
	let base = origin + '/'
	if (configured)
		try {
			const url = new URL(configured)
			if (url.origin === origin && !url.username && !url.password)
				base = origin + url.pathname.replace(/\/*$/, '/')
		} catch {
			/* Use the trusted current origin. */
		}
	const principal =
		username && !['.', '..'].includes(username) ? 'principals/' + encodeURIComponent(username) + '/' : ''
	return base + 'dav/' + principal
}
