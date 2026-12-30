import type { Project, UserGeneralSettings, UserInfoBody } from '@sdk/types.gen'
import type { Theme } from '../shell/prefs'
import type { Lang } from '../board/types'
import { isLocale } from '../i18n/locales'
import { dateLocale } from '../i18n/messages.svelte'

// .81 stores a JSON object with independently evolving keys. Reading one
// preference should not require decoding, writing or replacing all the others.
type Settings = UserGeneralSettings | undefined
export function frontend(settings: Settings): Readonly<Record<string, unknown>> {
	const f = settings?.frontend_settings
	return f && typeof f === 'object' && !Array.isArray(f) ? (f as Record<string, unknown>) : {}
}
export const themes: Theme[] = ['auto', 'light', 'dark', 'stars']
export const views = ['first', 'list', 'gantt', 'table', 'kanban'] as const
export const formats = [
	'relative',
	'mm-dd-yyyy',
	'dd-mm-yyyy',
	'yyyy-mm-dd',
	'mm/dd/yyyy',
	'dd/mm/yyyy',
	'yyyy/mm/dd',
	'dayMonthYear',
	'weekdayDayMonthYear',
] as const
const elapsedUnits = [
	['year', 365 * 86400],
	['month', 30 * 86400],
	['day', 86400],
	['hour', 3600],
	['minute', 60],
] as const
export const relations = [
	'subtask',
	'parenttask',
	'related',
	'duplicates',
	'blocking',
	'blocked',
	'precedes',
	'follows',
	'copiedfrom',
	'copiedto',
] as const
export function currentTheme(schema: string): Theme {
	return themes.find((t) => t === schema) ?? (schema === 'starlight' ? 'stars' : 'auto')
}
export function localKey(
	user: UserInfoBody | undefined,
	setting: 'theme' | 'lang' | 'recent' | 'projectLayout',
) {
	const id = user?.id
	return id && id > 0 && Number.isSafeInteger(id) ? 'person.' + id + '.' + setting : undefined
}
export function accountTheme(user: UserInfoBody | undefined, device?: Theme): Theme {
	const value = frontend(user?.settings).color_schema
	return typeof value === 'string' && (value === 'starlight' || themes.some((t) => t === value))
		? currentTheme(value)
		: (device ?? 'auto')
}
// Previous clients keyed device overrides by the corresponding account setting.
export function visualKey(user: UserInfoBody | undefined, kind: 'theme' | 'lang') {
	const key = localKey(user, kind)
	if (!key) return
	const language = user?.settings?.language
	const saved =
		kind === 'theme' ? accountTheme(user) : isLocale(language) ? language : 'auto'
	return key + '.' + saved
}
// Only explicit choices for this account are eligible. The server checks
// the two fields again under its row lock, even on a concurrent first login.
export function legacyAppearance(user: UserInfoBody) {
	const patch: { language?: string; frontend_settings?: { color_schema: string } } = {}
	const language = visualKey(user, 'lang')
	const theme = visualKey(user, 'theme')
	try {
		if (language && !user.settings?.language) {
			const stored = localStorage.getItem('astering.ui.' + language)
			if (isLocale(stored)) patch.language = stored
		}
		if (theme && frontend(user.settings).color_schema == null) {
			const stored = localStorage.getItem('astering.ui.' + theme)
			if (stored && themes.some((t) => t === stored))
				patch.frontend_settings = { color_schema: stored === 'stars' ? 'starlight' : stored }
		}
	} catch {
		// Browser storage is optional.
	}
	return patch
}

export function defaultView(p?: Project, settings?: UserGeneralSettings) {
	const requested = frontend(settings).default_view
	const kind = views.find((view) => view === requested) ?? 'kanban'
	return p?.views?.find((view) => view.view_kind === kind) ?? p?.views?.[0]
}
/** Never silently switch a draft to an unrelated team project if the
 * requested project or personal default has become read-only. */
export function projectChoice(projects: Project[], settings: Settings, explicit?: number) {
	const target = explicit || settings?.default_project_id
	const match = projects.find(
		(p) => p.id && p.id > 0 && !p.is_archived && (p.max_permission ?? 0) >= 1 && (!target || target === p.id),
	)
	return match?.id ?? 0
}
export function defaultsFor(settings: Settings) {
	const pref = frontend(settings)
	const minimum = pref.minimum_priority
	return {
		// Preserve an explicit view preference and use the board for new accounts.
		view: views.find((view) => view === pref.default_view) ?? 'kanban',
		relation: relations.find((k) => k === pref.default_task_relation_type) ?? 'subtask',
		minimum:
			typeof minimum === 'number' && Number.isInteger(minimum) && minimum >= 1 && minimum <= 5 ? minimum : 1,
		counts: pref.always_show_bucket_task_count === true,
		recent: pref.show_last_viewed !== false,
		newest: pref.comment_sort_order === 'desc',
		sound: pref.play_sound_when_done !== false,
	}
}
const positive = (n: unknown): n is number => Number.isSafeInteger(n) && Number(n) > 0
export function recentIds(raw: unknown, id?: number) {
	const valid = Array.isArray(raw) ? raw.filter(positive) : []
	return [...new Set(positive(id) ? [id, ...valid] : valid)].slice(0, 6)
}
export function recentProjects(user: UserInfoBody, projects: Project[]) {
	const key = localKey(user, 'recent')
	if (!key || !defaultsFor(user.settings).recent) return []
	try {
		const ids = recentIds(JSON.parse(localStorage.getItem('astering.ui.' + key) ?? '[]'))
		if (!ids.length) return []
		const byId = new Map(projects.filter((p) => p.id && !p.is_archived).map((p) => [p.id, p]))
		return ids.flatMap((id) => byId.get(id) ?? [])
	} catch {
		return []
	}
}
export function rememberProject(user: UserInfoBody, p?: Project) {
	const key = localKey(user, 'recent')
	if (!key) return
	const address = 'astering.ui.' + key
	try {
		if (!defaultsFor(user.settings).recent) {
			localStorage.removeItem(address)
			return
		}
		if (!positive(p?.id) || p.is_archived) return
		const old = localStorage.getItem(address)
		let ids: unknown
		try {
			ids = JSON.parse(old ?? '[]')
		} catch {
			ids = []
		}
		const value = JSON.stringify(recentIds(ids, p.id))
		if (old !== value) localStorage.setItem(address, value)
	} catch {
		/* Read-only browser storage. */
	}
}
// Construct reusable ICU formatters once per board, never once per task.
// Keep explicit numeric formats stable regardless of the browser's locale.
export function taskDates(lang: Lang, zone?: string, settings?: UserGeneralSettings) {
	const locale = dateLocale(lang)
	const f = frontend(settings)
	const style = formats.find((v) => v === f.date_display)
	const cycle = f.time_format === '12h' ? 'h12' : 'h23'
	let timezone = zone
	try {
		new Intl.DateTimeFormat(locale, { timeZone: timezone })
	} catch {
		timezone = undefined
	}
	const options = { timeZone: timezone }
	const time = new Intl.DateTimeFormat(locale, {
		...options,
		hour: '2-digit',
		minute: '2-digit',
		hourCycle: cycle,
	})
	const verbose = style === 'dayMonthYear' || style === 'weekdayDayMonthYear'
	const classic = new Intl.DateTimeFormat(locale, {
		...options,
		month: verbose ? 'long' : 'short',
		day: 'numeric',
		year: verbose ? 'numeric' : undefined,
		weekday: style === 'weekdayDayMonthYear' ? 'long' : undefined,
		hour: '2-digit',
		minute: '2-digit',
		hourCycle: cycle,
	})
	const pattern = style && /^(?:mm|dd|yyyy)[\/-]/.test(style) ? style : ''
	const numeric =
		pattern || style === 'relative'
			? new Intl.DateTimeFormat('en-CA', { ...options, day: '2-digit', month: '2-digit', year: 'numeric' })
			: undefined
	const pieces = (at: number) => {
		const raw = numeric!.formatToParts(at)
		const part = (type: string) => raw.find((x) => x.type === type)?.value ?? ''
		return { yyyy: part('year'), mm: part('month'), dd: part('day') }
	}
	const epoch = (at: number) => {
		const { yyyy, mm, dd } = pieces(at)
		return Date.UTC(+yyyy, +mm - 1, +dd)
	}
	const formattedNumber = (at: number) => {
		const p = pieces(at)
		return pattern.replace(/(mm|dd|yyyy)/g, (k) => p[k as keyof typeof p]) + ' ' + time.format(at)
	}
	const human = style === 'relative' ? new Intl.RelativeTimeFormat(locale, { numeric: 'auto' }) : undefined
	let elapsed: Intl.RelativeTimeFormat | undefined
	let exact: Intl.DateTimeFormat | undefined
	return {
		resolvedOptions: () => classic.resolvedOptions(),
		format(at: number, now = Date.now()) {
			if (pattern) return formattedNumber(at)
			if (human) {
				const days = (epoch(at) - epoch(now)) / 86400000
				if (Math.abs(days) <= 6) return human.format(days, 'day') + ' ' + time.format(at)
			}
			return classic.format(at)
		},
		timestamp(at: number, now = Date.now()) {
			if (pattern) return formattedNumber(at)
			if (verbose) return classic.format(at)
			const seconds = (at - now) / 1000
			const unit = elapsedUnits.find(([, size]) => Math.abs(seconds) >= size)
			if (!unit) return lang === 'zh-CN' ? '刚刚' : 'Just now'
			elapsed ??= new Intl.RelativeTimeFormat(locale)
			return elapsed.format(Math.round(seconds / unit[1]), unit[0])
		},
		exact(at: number) {
			exact ??= new Intl.DateTimeFormat(locale, {
				...options,
				weekday: 'long',
				day: 'numeric',
				month: 'long',
				year: 'numeric',
				hour: 'numeric',
				minute: '2-digit',
				hourCycle: cycle,
			})
			return exact.format(at)
		},
	}
}
