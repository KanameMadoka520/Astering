import type { ConnectionSettings, TokenPresets } from '@sdk/types.gen'
import { catalog, type Choice } from './model'
export const access = 'mcp:access'
export const mcpTemplates = ['read_only', 'typed', 'full', 'none'] as const
type Template = (typeof mcpTemplates)[number]
export function grant(template: Template, rules: TokenPresets, rows: Choice[]) {
	const groups: Record<string, string | string[] | null> = template === 'none' ? {} : (rules[template] ?? {})
	function match(name: string, group: string) {
		if (!Object.hasOwn(groups, group)) return false
		const allowed = groups[group]
		return allowed === '*' || (Array.isArray(allowed) && allowed.includes(name))
	}
	return rows
		.filter((r) => r.key === access || match(r.name, '*') || match(r.name, r.group))
		.map((r) => r.key)
}
export function addresses(defaultOrigin: string, raw?: string) {
	if (!raw || /[\s\\#?]/u.test(raw)) return ''
	try {
		const u = new URL(raw)
		if (
			u.origin !== defaultOrigin ||
			u.username ||
			u.password ||
			!/^\/(?:[A-Za-z0-9._~-]+\/)*api\/v2\/mcp\/?$/.test(u.pathname)
		)
			return ''
		const local = ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname)
		return u.protocol === 'https:' || (local && u.protocol === 'http:') ? u.href : ''
	} catch {
		return ''
	}
}
export function connection(origin: string, source: ConnectionSettings) {
	const rows = catalog(source.routes ?? {})
	return {
		url: addresses(origin, source.endpoint),
		presets: source.presets ?? {},
		rows,
		available: rows.some((r) => r.key === access),
	}
}
export type McpCatalog = ReturnType<typeof connection>
export function eligible(view: McpCatalog | undefined, selection?: Record<string, string[] | null>) {
	if (!view?.available || !view.url || !selection || !selection.mcp?.includes('access')) return false
	const keys = new Set(view.rows.map((r) => r.key))
	return Object.entries(selection).every(
		([g, items]) => Array.isArray(items) && items.every((name) => keys.has(g + ':' + name)),
	)
}
