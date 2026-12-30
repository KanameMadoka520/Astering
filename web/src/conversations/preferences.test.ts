import { describe, expect, it } from 'vitest'
import { edit, normalize, replace, templateList, without } from './preferences'
import type { AssistantProfile } from '@sdk/types.gen'

describe('scenario edits', () => {
	const custom: AssistantProfile = {
		id: 'custom-1',
		name: '方案 A',
		options: {
			mode: 'write',
			allow_delete: true,
			mcp_server_ids: ['do-not-carry'],
			tool_modules: { compass: 'read' },
			write_project_ids: [6],
		},
	}
	const initial = { revision: 8, profiles: [custom], default_profile: 'custom-1' }
	it('separates active permissions, offline settings and persistence', () => {
		const draft = edit(custom)
		draft.options.mode = 'read'
		draft.options.tool_modules.notes = 'read'
		draft.options.write_project_ids.push(7)
		const next = replace(initial, 'custom-1', draft)!
		expect(next.revision).toBe(8)
		expect(next.profiles).toHaveLength(1)
		expect(next.profiles[0]!.options).toMatchObject({
			mode: 'read',
			allow_delete: false,
			mcp_server_ids: [],
			write_project_ids: [6, 7],
			tool_modules: { project_tasks: 'write', compass: 'read', notes: 'read' },
		})
		expect(initial.profiles[0]!.options).toMatchObject({
			mode: 'write',
			allow_delete: true,
			mcp_server_ids: ['do-not-carry'],
			write_project_ids: [6],
		})
	})
	it('never broadens an empty write scope accidentally', () => {
		const draft = edit(custom)
		draft.options.write_project_ids = []
		expect(normalize(draft)).toBeUndefined()
		expect(replace(initial, 'custom-1', draft)).toBeUndefined()
		draft.restrict = false
		expect(normalize(draft)?.write_project_ids).toEqual([])
	})
	it('keeps unspecified project tools read-only when enabling writes for a different module', () => {
		const legacy = edit({ id: 'custom-legacy', options: { mode: 'read' } })
		legacy.options.mode = 'write'
		legacy.options.tool_modules.compass = 'write'
		expect(normalize(legacy)?.tool_modules).toEqual({
			project_tasks: 'read',
			compass: 'write',
			notes: 'off',
			wellness: 'off',
		})
		expect(
			edit({ options: { mode: 'read', tool_modules: { project_tasks: 'write' } } }).options.tool_modules
				.project_tasks,
		).toBe('write')
	})
	it('prevents new empty, malformed and excess profiles', () => {
		const draft = edit(templateList(initial, true)[0]!)
		expect(replace(initial, 'custom-new', draft)).toBeUndefined()
		draft.name = '新模板'
		expect(replace(initial, 'ask', draft)).toBeUndefined()
		expect(replace({ profiles: Array(20).fill(custom) }, 'custom-new', draft)).toBeUndefined()
		expect(replace(initial, 'custom-new', draft)?.profiles).toHaveLength(2)
		for (const value of [-1, 1.2, Number.NaN, 41]) {
			draft.options.max_rounds = value
			expect(replace(initial, 'custom-new', draft)).toBeUndefined()
		}
	})
	it('falls back to read only when removing the default', () => {
		expect(without(initial, 'custom-1')).toEqual({ revision: 8, default_profile: 'full', profiles: [] })
		expect(without({ ...initial, default_profile: 'plan' }, 'custom-1').default_profile).toBe('plan')
	})
})
