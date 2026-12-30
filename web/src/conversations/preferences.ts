import type { AssistantPreferences, AssistantOptions, AssistantProfile, ToolModules } from '@sdk/types.gen'
import { defaultChatProfile, profiles } from './live'

export interface Scenario {
	name: string
	options: Required<Omit<AssistantOptions, 'tool_modules' | 'mcp_server_ids' | 'write_project_ids'>> & {
		tool_modules: Required<ToolModules>
		mcp_server_ids: string[]
		write_project_ids: number[]
	}
	restrict: boolean
}

export function edit(profile: AssistantProfile): Scenario {
	const o = profile.options
	return {
		name: profile.id?.startsWith('custom-') ? (profile.name ?? '') : '',
		options: {
			mode: o?.mode ?? 'read',
			approval: o?.approval ?? 'smart',
			allow_delete: o?.mode === 'write' && !!o.allow_delete,
			connection_id: o?.connection_id ?? '',
			project_id: o?.project_id ?? 0,
			tool_modules: {
				project_tasks: o?.tool_modules?.project_tasks ?? (o?.mode === 'write' ? 'write' : 'read'),
				compass: o?.tool_modules?.compass ?? 'off',
				notes: o?.tool_modules?.notes ?? 'off',
				wellness: o?.tool_modules?.wellness ?? 'off',
			},
			write_project_ids: [...(o?.write_project_ids ?? [])],
			search_mode: o?.search_mode ?? 'auto',
			mcp_server_ids: [...(o?.mcp_server_ids ?? [])],
			enable_subagents: !!o?.enable_subagents,
			max_rounds: o?.max_rounds ?? 16,
			max_operations: o?.max_operations ?? 40,
			timeout_seconds: o?.timeout_seconds ?? 180,
			token_budget: o?.token_budget ?? 0,
			stop_at_segment_limit: !!o?.stop_at_segment_limit,
		},
		restrict: !!o?.write_project_ids?.length,
	} satisfies Scenario
}
export function normalize(draft: Scenario, automation = false) {
	const o = draft.options
	const inRange = (n: number, min: number, max: number) => Number.isInteger(n) && n >= min && n <= max
	if (
		!inRange(o.max_rounds, 1, 40) ||
		!inRange(o.max_operations, 1, 100) ||
		!inRange(o.timeout_seconds, 1, 600) ||
		!inRange(o.token_budget, 0, 1000000)
	)
		return
	if (draft.restrict && (!o.write_project_ids.length || o.write_project_ids.length > 50)) return
	return {
		...o,
		tool_modules: automation ? { ...o.tool_modules, wellness: 'off' as const } : o.tool_modules,
		write_project_ids: draft.restrict ? [...o.write_project_ids] : [],
		allow_delete: o.mode === 'write' && o.allow_delete,
	}
}

export function replace(current: AssistantPreferences, id: string, draft: Scenario) {
	const options = normalize(draft)
	const name = draft.name.trim()
	if (!options || !name || Array.from(name).length > 80) return
	const items = current.profiles?.slice() ?? []
	const entry = { id, name, options: { ...options, mcp_server_ids: [] } }
	const index = items.findIndex((i) => i.id === id)
	if (index >= 0) items[index] = entry
	else if (id.startsWith('custom-') && items.length < 20) items.push(entry)
	else return
	return { revision: current.revision, default_profile: current.default_profile, profiles: items }
}
export function without(current: AssistantPreferences, id: string) {
	return {
		revision: current.revision,
		default_profile: current.default_profile === id ? defaultChatProfile : current.default_profile,
		profiles: (current.profiles ?? []).filter((p) => p.id !== id),
	}
}
export function templateList(prefs: AssistantPreferences, zh: boolean) {
	return profiles({ preferences: prefs }, zh)
}
