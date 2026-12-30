import { describe, it, expect, vi } from 'vitest'
import type { Project } from '@sdk/types.gen'
import {
	defaultView,
	projectChoice,
	defaultsFor,
	taskDates,
	accountTheme,
	visualKey,
	legacyAppearance,
	recentIds,
	rememberProject,
	recentProjects,
} from './preferred'
import { projectURL } from '../core/navigation.svelte'

const project: Project = {
	id: 1,
	views: [
		{ id: 2, view_kind: 'list' },
		{ id: 4, view_kind: 'kanban' },
	],
}
const saved = {
	frontend_settings: {
		default_view: 'list',
		color_schema: 'starlight',
		minimum_priority: 3,
		always_show_bucket_task_count: false,
		show_last_viewed: true,
		play_sound_when_done: false,
		comment_sort_order: 'asc',
		default_task_relation_type: 'precedes',
	},
}
const identity = { id: 1, settings: saved }
describe('Preference consumers', () => {
	it('shows oldest comments first unless newest was explicitly selected', () => {
		expect(defaultsFor(undefined).newest).toBe(false)
		expect(defaultsFor({ frontend_settings: { comment_sort_order: 'asc' } }).newest).toBe(false)
		expect(defaultsFor({ frontend_settings: { comment_sort_order: 'desc' } }).newest).toBe(true)
	})
	it('chooses a writable destination, without falling through on a stale preference', () => {
		const projects: Project[] = [
			{ id: 1, max_permission: 0 },
			{ id: 2, max_permission: 2 },
			{ id: 3, max_permission: 1 },
			{ id: 4, is_archived: true, max_permission: 2 },
		]
		const saved = { default_project_id: 3 }
		expect(projectChoice(projects, undefined)).toBe(2)
		expect(projectChoice(projects, saved)).toBe(3)
		expect(projectChoice(projects, saved, 2)).toBe(2)
		for (const id of [1, 4, 123]) {
			expect(projectChoice(projects, { default_project_id: id })).toBe(0)
			expect(projectChoice(projects, saved, id)).toBe(0)
		}
	})
	it('honors an explicit default view, and preserves kanban when no preference exists', () => {
		expect(projectURL(project)).toBe('/projects/1/4')
		expect(projectURL(project, saved)).toBe('/projects/1/2')
		expect(defaultView(project, { frontend_settings: { default_view: 'first' } })?.id).toBe(2)
		expect(defaultView(project, { frontend_settings: { default_view: 'table' } })?.id).toBe(2)
	})
	it('applies display preferences without treating false as missing', () => {
		expect(defaultsFor(saved)).toEqual({
			view: 'list',
			minimum: 3,
			counts: false,
			sound: false,
			newest: false,
			relation: 'precedes',
			recent: true,
		})
		expect(
			defaultsFor({ frontend_settings: { minimum_priority: 19, default_task_relation_type: 'unknown' } }),
		).toMatchObject({ minimum: 1, relation: 'subtask' })
		expect(defaultsFor(undefined).counts).toBe(false)
		expect(defaultsFor({ frontend_settings: { always_show_bucket_task_count: true } }).counts).toBe(true)
	})
	it('separates local overrides across users and when the account theme changes', () => {
		expect(visualKey(undefined, 'theme')).toBeUndefined()
		expect(visualKey(identity, 'theme')).not.toBe(visualKey({ ...identity, id: 2 }, 'theme'))
		expect(visualKey(identity, 'theme')).not.toBe(visualKey({ id: 1 }, 'theme'))
		expect(accountTheme(identity)).toBe('stars')
		expect(accountTheme({ id: 2 })).toBe('auto')
	})
	it('imports only account-specific theme and language when their cloud fields are empty', () => {
		const legacy: Record<string, string> = {
			'astering.ui.person.1.lang.auto': 'zh-CN',
			'astering.ui.person.1.theme.auto': 'stars',
			'astering.ui.person.1.theme.light': 'dark',
			'astering.ui.lang': 'en',
		}
		vi.stubGlobal('localStorage', { getItem: (key: string) => legacy[key] ?? null })
		try {
			expect(legacyAppearance({ id: 1 })).toEqual({ language: 'zh-CN', frontend_settings: { color_schema: 'starlight' } })
			expect(legacyAppearance({ id: 2 })).toEqual({})
			expect(legacyAppearance({ id: 1, settings: { language: 'en', frontend_settings: { color_schema: 'light' } } })).toEqual({})
			vi.stubGlobal('localStorage', { getItem: () => { throw Error() } })
			expect(legacyAppearance({ id: 1 })).toEqual({})
		} finally {
			vi.unstubAllGlobals()
		}
	})
	it('never restores hidden projects or labels from local storage', () => {
		expect(recentIds([NaN, 4, 0, '30', 1, 3, 7, 2, 8, 9], 2)).toEqual([2, 4, 1, 3, 7, 8])
		const entries = new Map<string, string>()
		vi.stubGlobal('localStorage', {
			getItem: (key: string) => entries.get(key),
			setItem: (key: string, value: string) => entries.set(key, value),
			removeItem: (key: string) => entries.delete(key),
		})
		try {
			rememberProject(identity, { id: 5, title: 'secret' })
			rememberProject(identity, { id: 7, title: 'hidden' })
			rememberProject(identity, project)
			expect([...entries.values()]).toEqual(['[1,7,5]'])
			expect(recentProjects(identity, [project, { id: 7, is_archived: true }])).toEqual([project])
			expect(recentProjects({ id: 2 }, [project])).toEqual([])
			rememberProject({ id: 1, settings: { frontend_settings: { show_last_viewed: false } } })
			expect(entries.size).toBe(0)
		} finally {
			vi.unstubAllGlobals()
		}
	})
	it('formats the calendar day in the account zone and preserves exact local time', () => {
		const due = Date.parse('2026-03-08T16:30:00Z')
		const settings = { frontend_settings: { date_display: 'dd/mm/yyyy', time_format: '12h' } }
		expect(taskDates('en', 'Asia/Shanghai', settings).format(due)).toMatch(/^09\/03\/2026 12:30/)
		expect(taskDates('en', 'America/New_York', settings).format(due)).toMatch(/^08\/03\/2026 12:30/)
		expect(
			taskDates('en', 'Asia/Shanghai', { frontend_settings: { date_display: 'relative' } }).format(
				due,
				due - 3600000,
			),
		).toBe('tomorrow 00:30')
		expect(() => taskDates('en', 'Invalid/Timezone').format(due)).not.toThrow()
	})
})
