import type { Project, UserGeneralSettings, UserGeneralSettingsWritable } from '@sdk/types.gen'
import type { Session } from '../core/session'
import type { Navigation } from '../core/navigation.svelte'
import type { Lang } from '../board/types'
import type { Theme } from '../shell/prefs'
import { accountTheme, defaultsFor } from './preferred'
export { themes, relations, views, formats, currentTheme } from './preferred'
export type Context = {
	session: Session
	lang: Lang
	nav: Navigation
	language: import('../i18n/locales').ChangeLanguage
	projects: Project[]
	exit: () => void
	theme: Theme
	appearance: (theme: Theme) => void
}
export const sections = ['general', 'avatar', 'email-update', 'sessions', 'password-update', 'totp'] as const
export type Section = (typeof sections)[number]
export function section(url: URL): Section {
	const key = url.pathname.replace(/\/$/, '').split('/').at(-1)
	return sections.find((k) => k === key) ?? 'general'
}
export const route = (tab: Section) => '/user/settings/' + tab
export function captions(zh: boolean) {
	return zh
		? ['常规与偏好', '头像', '收件邮箱', '登录设备', '登录密码', '两步验证']
		: ['General', 'Avatar', 'Email', 'Sessions', 'Password', 'Two-factor']
}
const data = (x: unknown): x is Record<string, unknown> => !!x && typeof x === 'object' && !Array.isArray(x)
const text = (x: unknown, def = '') => (typeof x === 'string' ? x : def)
const yes = (x: unknown, def = false) => (typeof x === 'boolean' ? x : def)
const integer = (x: unknown, min: number, max: number, def: number) =>
	typeof x === 'number' && Number.isInteger(x) && x >= min && x <= max ? x : def
const time = (x: unknown, def: string) =>
	typeof x === 'string' && /^([01]?\d|2[0-3]):[0-5]\d$/.test(x) ? x.padStart(5, '0') : def
function reminders(raw: unknown) {
	if (!Array.isArray(raw)) return []
	return raw.flatMap((r) =>
		data(r) && typeof r.relative_period === 'number' && Number.isSafeInteger(r.relative_period)
			? [{ relative_period: r.relative_period }]
			: [],
	)
}
export function normalize(raw: UserGeneralSettings, lang: import('../i18n/locales').Locale, theme: Theme) {
	// The settings response can be newer than the shell on the first sign-in.
	const savedTheme = accountTheme({ settings: raw }, theme)
	const pref = defaultsFor(raw)
	const f = data(raw.frontend_settings) ? raw.frontend_settings : {}
	return {
		name: text(raw.name),
		language: text(raw.language) || lang,
		timezone: text(raw.timezone, 'UTC'),
		week_start: integer(raw.week_start, 0, 6, 1),
		default_project_id: raw.default_project_id ?? 0,
		discoverable_by_name: yes(raw.discoverable_by_name),
		discoverable_by_email: yes(raw.discoverable_by_email),
		email_reminders_enabled: yes(raw.email_reminders_enabled),
		overdue_tasks_reminders_enabled: yes(raw.overdue_tasks_reminders_enabled),
		overdue_tasks_reminders_time: time(raw.overdue_tasks_reminders_time, '09:00'),
		frontend_settings: {
			play_sound_when_done: yes(f.play_sound_when_done, true),
			quick_add_magic_mode: text(f.quick_add_magic_mode, 'vikunja'),
			color_schema: savedTheme === 'stars' ? 'starlight' : (savedTheme as string),
			allow_icon_changes: yes(f.allow_icon_changes, true),
			filter_id_used_on_overview:
				typeof f.filter_id_used_on_overview === 'number' ? f.filter_id_used_on_overview : 0,
			default_view: pref.view as string,
			minimum_priority: pref.minimum,
			default_due_time: time(f.default_due_time, ''),
			date_display: text(f.date_display, 'relative'),
			time_format: text(f.time_format, '24h'),
			default_task_relation_type: pref.relation as string,
			background_brightness:
				typeof f.background_brightness === 'number'
					? f.background_brightness
					: (null as number | null | undefined),
			always_show_bucket_task_count: pref.counts,
			show_last_viewed: yes(f.show_last_viewed, true),
			comment_sort_order: pref.newest ? 'desc' : 'asc',
			quick_add_default_reminders: reminders(f.quick_add_default_reminders),
			time_tracking_default_start: time(f.time_tracking_default_start, '09:00'),
		},
	}
}
export type Form = ReturnType<typeof normalize>
export function draftChanges(base: Form, draft: Form) {
	const { frontend_settings: f, ...rest } = draft
	const changed = Object.fromEntries(
		Object.entries(rest).filter(([key, value]) => base[key as keyof Form] !== value),
	) as UserGeneralSettingsWritable
	const frontend = Object.fromEntries(
		Object.entries(f)
			.filter(
				([key, value]) =>
					JSON.stringify(base.frontend_settings[key as keyof typeof f]) !== JSON.stringify(value),
			)
			.map(([k, v]) => [
				k,
				v === undefined || v === '' || (k === 'filter_id_used_on_overview' && v === 0) ? null : v,
			]),
	)
	if (Object.keys(frontend).length) changed.frontend_settings = frontend
	return changed
}
function reconcileFields<T extends object>(before: T, attempted: T, current: T, keepDraft: boolean) {
	const form = { ...current }
	let conflict = false
	for (const key of Object.keys(attempted) as (keyof T)[]) {
		const previous = JSON.stringify(before[key])
		const draft = JSON.stringify(attempted[key])
		const latest = JSON.stringify(current[key])
		if (draft === previous || draft === latest) continue
		if (latest !== previous) conflict = true
		if (latest === previous || keepDraft) form[key] = attempted[key]
	}
	return { form, conflict }
}
export function reconcileSettings(before: Form, attempted: Form, current: Form, keepDraft = false) {
	const { frontend_settings: previousPreferences, ...previousAccount } = before
	const { frontend_settings: pendingPreferences, ...pendingAccount } = attempted
	const { frontend_settings: currentPreferences, ...currentAccount } = current
	const account = reconcileFields(previousAccount, pendingAccount, currentAccount, keepDraft)
	const frontend = reconcileFields(previousPreferences, pendingPreferences, currentPreferences, keepDraft)
	return {
		form: { ...account.form, frontend_settings: frontend.form },
		conflict: account.conflict || frontend.conflict,
	}
}
export function validate(f: Form, zh: boolean) {
	const frontend = f.frontend_settings
	if (f.name.includes('\0') || !f.timezone.trim())
		return zh ? '检查姓名和时区。' : 'Check your name and time zone.'
	if (
		!time(f.overdue_tasks_reminders_time, '') ||
		!time(frontend.time_tracking_default_start, '') ||
		(frontend.default_due_time && !time(frontend.default_due_time, ''))
	)
		return zh ? '请填写完整的小时和分钟。' : 'Enter both hours and minutes.'
	const n = frontend.background_brightness
	if (n != null && integer(n, 0, 100, -1) === -1)
		return zh
			? '亮度请填 0 至 100 的整数，或留空。'
			: 'Use a whole brightness value from 0 to 100 or clear the field.'
	if (frontend.quick_add_default_reminders.some((r) => !Number.isSafeInteger(r.relative_period)))
		return zh ? '检查默认提醒的时间。' : 'Check your reminder times.'
	return ''
}
export function validPassword(password: string) {
	return [...password].length >= 8 && new TextEncoder().encode(password).length <= 72
}
export function permittedURL(raw: string, origin: string) {
	try {
		const u = new URL(raw, origin)
		if (
			u.username ||
			u.password ||
			(u.protocol !== 'https:' && !(u.protocol === 'http:' && u.origin === origin))
		)
			return
		return u.href
	} catch {
		return
	}
}
export function resources(raw: unknown, origin: string) {
	if (!data(raw)) return []
	return Object.values(raw).flatMap((r) => {
		if (!data(r) || typeof r.text !== 'string' || typeof r.url !== 'string' || !r.text.trim()) return []
		const href = permittedURL(r.url, origin)
		return href ? [{ text: r.text, href }] : []
	})
}
