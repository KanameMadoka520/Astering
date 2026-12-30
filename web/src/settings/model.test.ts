import { describe, it, expect } from 'vitest'
import {
	normalize,
	draftChanges,
	reconcileSettings,
	currentTheme,
	validPassword,
	validate,
	resources,
	section,
} from './model'
import { square } from './crop'
const initial = normalize(
	{
		name: 'Anna',
		timezone: 'Asia/Shanghai',
		week_start: 0,
		overdue_tasks_reminders_time: '9:00',
		frontend_settings: {
			quick_add_magic_mode: 'todoist',
			minimum_priority: 4,
			live_notes_keep_awake: true,
			my_group: { key: 17 },
		},
	},
	'en',
	'stars',
)
describe('Account preferences', () => {
	it('uses the fetched theme even if the shell still shows the previous choice', () => {
		const loaded = (color_schema: string) =>
			normalize({ frontend_settings: { color_schema } }, 'zh-CN', 'dark').frontend_settings.color_schema
		expect(loaded('light')).toBe('light')
		expect(loaded('auto')).toBe('auto')
		expect(loaded('starlight')).toBe('starlight')
		expect(loaded('unknown')).toBe('dark')
	})
	it('starts on General and preserves old deep links', () => {
		expect(section(new URL('https://ui.test/user/settings'))).toBe('general')
		expect(section(new URL('https://ui.test/user/settings/password-update/'))).toBe('password-update')
	})
	it('keeps API defaults and normalizes single-digit hours', () => {
		expect(initial).toMatchObject({
			name: 'Anna',
			week_start: 0,
			timezone: 'Asia/Shanghai',
			overdue_tasks_reminders_time: '09:00',
		})
		expect(currentTheme(initial.frontend_settings.color_schema)).toBe('stars')
		expect(validate(initial, true)).toBe('')
		expect(validate({ ...initial, overdue_tasks_reminders_time: '24:00' }, true)).toBeTruthy()
	})
	it('sends only edited fields without clobbering notebook or extension preferences', () => {
		const edited = structuredClone(initial)
		expect(draftChanges(initial, edited)).toEqual({})
		edited.frontend_settings.quick_add_default_reminders.push({ relative_period: -900 })
		edited.name = ''
		expect(draftChanges(initial, edited)).toEqual({
			name: '',
			frontend_settings: { quick_add_default_reminders: [{ relative_period: -900 }] },
		})
	})
	it('encodes absent optional fields as RFC7396 removals', () => {
		const saved = structuredClone(initial)
		saved.frontend_settings.filter_id_used_on_overview = -4
		saved.frontend_settings.default_due_time = '15:00'
		saved.frontend_settings.background_brightness = 5
		expect(draftChanges(saved, initial)).toEqual({
			frontend_settings: {
				filter_id_used_on_overview: null,
				background_brightness: null,
				default_due_time: null,
			},
		})
	})
	it('keeps new server values and only restores edits to fields that remained untouched', () => {
		const attempted = structuredClone(initial)
		attempted.name = 'Saved with lost receipt'
		attempted.frontend_settings.time_format = '12h'
		attempted.frontend_settings.quick_add_default_reminders = [{ relative_period: -900 }]
		attempted.frontend_settings.minimum_priority = 3
		const latest = structuredClone(initial)
		latest.name = 'Name saved elsewhere'
		latest.week_start = 4
		latest.frontend_settings.time_format = '12h'
		latest.frontend_settings.minimum_priority = 5
		const recovered = reconcileSettings(initial, attempted, latest)
		expect(recovered.conflict).toBe(true)
		expect(draftChanges(latest, recovered.form)).toEqual({
			frontend_settings: { quick_add_default_reminders: [{ relative_period: -900 }] },
		})
	})
	it('respects character minimum and UTF-8 byte limit', () => {
		expect(validPassword('🔭'.repeat(7))).toBe(false)
		expect(validPassword('🔭'.repeat(18))).toBe(true)
		expect(validPassword('🔭'.repeat(19))).toBe(false)
	})
	it('removes unsafe provider links and credentials', () => {
		const urls = [
			'/settings',
			'https://docs.test/',
			'javascript:void(0)',
			'https://example@docs.test',
			'data:text/html,test',
		]
		const rows = resources(
			Object.fromEntries(urls.map((url, i) => [i, { url, text: 'Site' }])),
			'https://site.test',
		)
		expect(rows.map((r) => r.href)).toEqual(['https://site.test/settings', 'https://docs.test/'])
	})
	it('uses the same source rectangle for square preview and upload', () => {
		expect(square(200, 100, 50, 50, 1)).toEqual({ side: 100, left: 50, top: 0 })
		expect(square(200, 100, 100, 100, 2)).toEqual({ side: 50, left: 150, top: 50 })
		expect(() => square(100, 50, 50, 0, 0)).toThrow()
	})
})
