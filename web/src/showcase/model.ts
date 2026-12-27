import type {
	DraftWritable,
	Event as Slot,
	Interval,
	Page,
	Preview,
	Project,
	Source,
	State,
} from '@sdk/types.gen'
import type { Lang } from '../board/types'
import type { Session } from '../core/session'
import type { Navigation } from '../core/navigation.svelte'
export type Context = { session: Session; lang: Lang; projects: Project[]; nav: Navigation }
export const timezone = 'Asia/Shanghai'
export const steps = ['profile', 'projects', 'tasks', 'content'] as const
export function slugOK(slug: string) {
	return /^[a-z0-9][a-z0-9-]{2,47}$/.test(slug)
}
export function normalize(d: DraftWritable = {}, empty = '') {
	return {
		custom_layout: d.custom_layout ?? false,
		slug: d.slug ?? '',
		title: d.title ?? empty,
		intro: d.intro ?? '',
		content: d.content ?? '',
		format: d.format ?? 'markdown',
		days: d.days ?? 7,
		start_hour: d.start_hour ?? 9,
		end_hour: d.end_hour ?? 21,
		// .81 persists nil as "no available days". Only a new draft gets workdays.
		weekdays: [...(d.weekdays === undefined ? [1, 2, 3, 4, 5] : (d.weekdays ?? []))].sort(),
		projects: (d.projects ?? []).map((p) => ({
			id: p.id ?? 0,
			alias: p.alias ?? '',
			mode: p.mode ?? 'hidden',
		})),
		tasks: (d.tasks ?? []).map((t) => ({ id: t.id ?? 0, alias: t.alias ?? '', hidden: t.hidden ?? false })),
	}
}
export type Draft = ReturnType<typeof normalize>
export const bytes = (s: string) => new TextEncoder().encode(s).length
const between = (n: number, min: number, max: number) => Number.isInteger(n) && n >= min && n <= max
const positive = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n > 0
const over = (s: string, n: number) => [...s].length > n
export function valid(d: Draft, zh: boolean) {
	if (!slugOK(d.slug))
		return zh
			? '网址需 3 至 48 个小写字母、数字或连字符，首位不能是连字符。'
			: 'Use 3–48 lowercase letters, digits or hyphens. Start with a letter or digit.'
	if (
		!between(d.days, 1, 31) ||
		!between(d.start_hour, 0, 23) ||
		!between(d.end_hour, 1, 24) ||
		d.start_hour >= d.end_hour
	)
		return zh
			? '请填写 1 至 31 个整天，联系结束时间要晚于开始时间。'
			: 'Use 1–31 whole days and a contact window ending after it starts.'
	if (!d.weekdays.every((day) => between(day, 0, 6)) || new Set(d.weekdays).size !== d.weekdays.length)
		return zh ? '请核对联系日。' : 'Check your contact days.'
	if (over(d.title, 100) || over(d.intro, 500))
		return zh
			? '标题最多 100 字，自我介绍最多 500 字。'
			: 'Limit the title to 100 and introduction to 500 characters.'
	if (!['markdown', 'html'].includes(d.format) || bytes(d.content) > 80000)
		return zh ? '正文限 80,000 字节。' : 'Content limit is 80,000 bytes.'
	if (
		d.projects.length > 20 ||
		new Set(d.projects.map((p) => p.id)).size !== d.projects.length ||
		d.projects.some(
			(p) => !positive(p.id) || over(p.alias, 100) || !['hidden', 'busy', 'titles'].includes(p.mode),
		)
	)
		return zh
			? '最多 20 个项目，项目别名限 100 字。'
			: 'Choose up to 20 projects with aliases up to 100 characters.'
	if (d.tasks.length > 500 || d.tasks.some((t) => !positive(t.id) || over(t.alias, 200)))
		return zh
			? '最多 500 个任务例外，任务别名限 200 字。'
			: 'Use up to 500 task rules with aliases up to 200 characters.'
	return ''
}
export function fingerprint(value: DraftWritable) {
	return JSON.stringify(normalize(value))
}
export function publicLinks(slug: string, site: string = location.origin) {
	if (!slugOK(slug)) return
	return { page: new URL('/p/' + slug, site).href, api: new URL('/api/v2/public/' + slug, site).href }
}
export function checkedState(value: State, goal?: Draft, step?: 'save' | 'publish' | 'unpublish') {
	const d = value.draft
	if (
		!d ||
		(value.published && !slugOK(value.published.slug ?? '')) ||
		(goal && fingerprint(goal) !== fingerprint(d)) ||
		(step === 'publish' && (!value.published || fingerprint(d) !== fingerprint(value.published))) ||
		(step === 'unpublish' && value.published)
	)
		throw new Error('Unconfirmed page')
	return { ...value, draft: d }
}
export type Settings = ReturnType<typeof checkedState>
export type VisibleSlot = Required<Pick<Slot, 'kind' | 'start' | 'end'>> & Slot
export type Free = Required<Interval>
export type Publication = Omit<Page, 'events' | 'free' | 'projects' | 'generated_at' | 'until'> & {
	events: VisibleSlot[]
	free: Free[]
	projects: string[]
	generated_at: string
	until: string
}
function when(s: unknown): s is string {
	return typeof s === 'string' && Number.isFinite(Date.parse(s))
}
function interval(v: Interval): v is Free {
	return when(v.start) && when(v.end) && Date.parse(v.end) > Date.parse(v.start)
}
function event(v: Slot): v is VisibleSlot {
	if (!v || !when(v.start) || !when(v.end)) return false
	return v.kind === 'busy' ? interval(v) : v.kind === 'deadline' && !v.all_day
}
export function page(value: Page, slug: string): Publication {
	const { events, free, projects, generated_at, until } = value
	if (
		value.slug !== slug ||
		value.timezone !== timezone ||
		!when(generated_at) ||
		!when(until) ||
		Date.parse(generated_at) >= Date.parse(until) ||
		!events?.every(event) ||
		!free?.every(interval) ||
		!projects?.every((x) => typeof x === 'string')
	)
		throw new Error('Invalid public schedule')
	return { ...value, events, free, projects, generated_at, until }
}
export type Original = { id: number; project_id: number; title: string }
function source(s: Source): s is Original {
	return positive(s.id) && positive(s.project_id) && typeof s.title === 'string'
}
export function preview(value: Preview, d: Draft) {
	const sources = value.sources ?? []
	const scope = new Set(d.projects.filter((p) => p.mode !== 'hidden').map((p) => p.id))
	if (!value.page || !sources.every(source) || sources.some((x) => !scope.has(x.project_id)))
		throw new Error('Invalid preview')
	return { page: page(value.page, d.slug), sources, stamp: fingerprint(d) }
}
export type Result = ReturnType<typeof preview>
export function sourcesWithRules(sources: Original[], d: Draft) {
	const ids = new Set(sources.map((t) => t.id))
	return [
		...sources,
		...d.tasks.filter((t) => !ids.has(t.id)).map((t) => ({ id: t.id, title: '', project_id: 0 })),
	]
}
export function display(lang: Lang) {
	const fmt = (opts: Intl.DateTimeFormatOptions) =>
		new Intl.DateTimeFormat(lang, { ...opts, timeZone: timezone })
	const short = fmt({ month: 'short', day: 'numeric', weekday: 'short' })
	const clock = fmt({ hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
	const full = fmt({ hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' })
	const day = (date: string | number) => short.format(new Date(date))
	const time = (date: string | number) => clock.format(new Date(date))
	const stamp = (date: string) => day(date) + ' · ' + full.format(new Date(date))
	function text(slot: VisibleSlot | Free) {
		const first = day(slot.start)
		if ('kind' in slot && slot.kind === 'deadline')
			return first + ' · ' + time(slot.start) + (lang === 'zh-CN' ? ' 截止' : ' due')
		if ('all_day' in slot && slot.all_day) {
			const last = day(Date.parse(slot.end) - 1)
			return first + (first === last ? '' : ' – ' + last) + (lang === 'zh-CN' ? ' · 全天' : ' · All day')
		}
		const last = day(slot.end)
		return first + ' · ' + time(slot.start) + ' – ' + (first === last ? '' : last + ' · ') + time(slot.end)
	}
	return { day, time, stamp, text }
}
