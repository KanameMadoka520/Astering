import type { CompassEntryBody, CompassSpaceBody, CompassEntriesListData } from '@sdk/types.gen'
import {
	isCompassEntryState,
	isCompassKind,
	isCompassEntryTheme,
	isCompassStateFilter,
	isCompassTheme,
	isCompassSort,
	type CompassKind,
	type CompassTheme,
	type CompassEntryTheme,
	type CompassSort,
	type CompassStateFilter,
} from './constants'
import type { CompassDraftFields } from './drafts'
import type { Navigation } from '../core/navigation.svelte'
import type { Session } from '../core/session'
import type { Lang } from '../board/types'
import { parseAudience, type AudienceChoice } from './audience'

export type Context = { session: Session; lang: Lang; nav: Navigation }
export type SectionContext = Context & { verifyAccess: (space: number, entry?: number) => Promise<boolean> }
export const id = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n > 0
export const page = (raw: string | null) => {
	const n = Number(raw)
	return id(n) && n <= 1000000 ? n : 1
}
export const kinds: Record<CompassKind, [string, string, string, string]> = {
	principle: ['原则', 'Principle', '哪些原则值得反复提醒自己？', 'What is worth reminding yourself of?'],
	vision: ['理想', 'Vision', '你希望未来是什么样子？', 'What future do you want to build?'],
	action: ['行动纲领', 'Action', '走向理想的第一步是什么？', 'What is the first step?'],
	memory: ['记忆', 'Memory', '哪一刻想要一直记住？', 'Which moment would you like to keep?'],
	note: ['札记', 'Note', '今天想留下什么？', 'What is on your mind today?'],
}
export const kindName = (kind: CompassKind, zh: boolean) => kinds[kind][zh ? 0 : 1]
export const themes: Record<CompassEntryTheme, [string, string]> = {
	inherit: ['跟随空间', 'Match space'],
	aurora: ['极光', 'Aurora'],
	solar: ['日冕', 'Solar'],
	nebula: ['星云', 'Nebula'],
	ink: ['墨', 'Ink'],
}
export const bins: Record<CompassStateFilter, [string, string]> = {
	active: ['书库', 'Library'],
	archived: ['归档', 'Archive'],
	all: ['书库及归档', 'All writings'],
	trashed: ['回收站', 'Trash'],
}
export const orders: Record<CompassSort, [string, string]> = {
	updated: ['最近修改', 'Updated'],
	created: ['最近创建', 'Created'],
	title: ['标题顺序', 'Title'],
}
export const fields: Record<keyof CompassDraftFields, [string, string]> = {
	title: ['标题', 'Title'],
	kind: ['类型', 'Kind'],
	subtitle: ['副标题', 'Subtitle'],
	content: ['正文', 'Content'],
	quote: ['题记', 'Epigraph'],
	category: ['分类', 'Category'],
	tags: ['标签', 'Tags'],
	theme: ['主题', 'Theme'],
	pinned: ['置顶', 'Pinned'],
}
export function normalizeSpace(source: CompassSpaceBody, expected?: number) {
	if (
		!id(source.id) ||
		(expected && source.id !== expected) ||
		!id(source.revision) ||
		!source.title ||
		!isCompassTheme(source.theme)
	)
		throw new Error('Invalid space')
	return {
		...source,
		id: source.id,
		title: source.title,
		theme: source.theme,
		motto: source.motto ?? '',
		introduction: source.introduction ?? '',
		revision: source.revision,
		max_permission: source.max_permission ?? 0,
		team_id: source.team_id ?? 0,
	}
}
export type Space = ReturnType<typeof normalizeSpace>
export function normalizeEntry(source: CompassEntryBody, expected?: number, space?: number) {
	if (
		!id(source.id) ||
		!id(source.space_id) ||
		(expected && source.id !== expected) ||
		(space && source.space_id !== space) ||
		!id(source.revision) ||
		!source.title ||
		!isCompassKind(source.kind) ||
		!isCompassEntryState(source.state) ||
		!isCompassEntryTheme(source.theme)
	)
		throw new Error('Invalid entry')
	const visibility = source as CompassEntryBody & {
		audience?: AudienceChoice
		restricted?: boolean
		can_manage_audience?: boolean
	}
	const canManageAudience = visibility.can_manage_audience === true
	const audience = canManageAudience ? parseAudience(visibility.audience) : undefined
	return {
		...source,
		id: source.id,
		space_id: source.space_id,
		revision: source.revision,
		title: source.title,
		kind: source.kind,
		state: source.state,
		theme: source.theme,
		pinned: !!source.pinned,
		subtitle: source.subtitle ?? '',
		content: source.content ?? '',
		quote: source.quote ?? '',
		category: source.category ?? '',
		tags: source.tags ?? [],
		max_permission: source.max_permission ?? 0,
		audience,
		restricted: visibility.restricted === true || !!audience,
		can_manage_audience: canManageAudience,
	}
}
export type Entry = ReturnType<typeof normalizeEntry>
export function writing(entry: Entry): CompassDraftFields {
	const { title, kind, subtitle, quote, category, theme, content, tags, pinned } = entry
	return { title, kind, subtitle, quote, category, theme, content, tags: [...tags], pinned }
}
export function envelope(entry: Entry, changes: Partial<CompassDraftFields & Pick<Entry, 'state'>>) {
	return { ...writing(entry), state: entry.state, ...changes, revision: entry.revision }
}
export type SpaceForm = {
	title: string
	motto: string
	introduction: string
	theme: CompassTheme
	team_id: number
	background_file_id: number
	background_focus_x: number
	background_focus_y: number
	background_scrim: 'soft' | 'medium' | 'strong'
}
export function spaceForm(s?: Space): SpaceForm {
	return {
		title: s?.title ?? '',
		motto: s?.motto ?? '',
		introduction: s?.introduction ?? '',
		theme: s?.theme ?? 'aurora',
		team_id: s?.team_id ?? 0,
		background_file_id: s?.background_file_id ?? 0,
		background_focus_x: s?.background_focus_x ?? 50,
		background_focus_y: s?.background_focus_y ?? 50,
		background_scrim: s?.background_scrim ?? 'medium',
	}
}
export type Book = {
	q: string
	kind: CompassKind | ''
	category: string
	tag: string
	state: CompassStateFilter
	sort: CompassSort
	pinned: boolean
	page: number
}
export const empty: Book = {
	q: '',
	kind: '',
	category: '',
	tag: '',
	state: 'active',
	sort: 'updated',
	pinned: false,
	page: 1,
}
export function parse(query: URLSearchParams): Book {
	const kind = query.get('kind'),
		state = query.get('state'),
		sort = query.get('sort')
	return {
		q: query.get('q')?.trim() || '',
		kind: isCompassKind(kind) ? kind : '',
		state: isCompassStateFilter(state) ? state : 'active',
		category: query.get('category')?.trim() || '',
		tag: query.get('tag')?.trim() || '',
		pinned: query.get('pinned') === '1',
		sort: isCompassSort(sort) ? sort : 'updated',
		page: page(query.get('page')),
	}
}
export function filters(book: Book): CompassEntriesListData['query'] {
	return {
		q: book.q || undefined,
		kind: book.kind || undefined,
		state: book.state,
		category: book.category || undefined,
		tag: book.tag || undefined,
		pinned: book.pinned ? 'true' : undefined,
		sort: book.sort,
		page: book.page,
		per_page: 24,
	}
}
export function library(number: number, state: Partial<Book> = {}, anchor = false) {
	const params = new URLSearchParams()
	const full = { ...empty, ...state }
	for (const name of Object.keys(empty) as (keyof Book)[]) {
		if (full[name] !== empty[name]) params.set(name, name === 'pinned' ? '1' : String(full[name]))
	}
	return '/compass/spaces/' + number + (params.size ? '?' + params : '') + (anchor ? '#compass-library' : '')
}
export const entryURL = (n: number) => '/compass/entries/' + n
export const newURL = (n: number, kind?: CompassKind | '') =>
	library(n) + '/write' + (kind ? '?kind=' + kind : '')
export function route(path: string) {
	const parsed =
		/^\/compass(?:\/(new|spaces|entries)(?:\/([1-9]\d*)(?:\/(settings|write|edit|history))?)?)?\/?$/.exec(
			path,
		)
	const group = parsed?.[1] ?? '',
		child = parsed?.[3] ?? '',
		n = Number(parsed?.[2])
	if (parsed && !group) return { screen: 'home' as const, id: 0 }
	if (group === 'new' && !parsed?.[2]) return { screen: 'new' as const, id: 0 }
	if (id(n) && group === 'spaces' && (!child || child === 'settings' || child === 'write'))
		return { screen: child || 'space', id: n, space: n }
	if (id(n) && group === 'entries' && (!child || child === 'edit' || child === 'history'))
		return { screen: child || 'reader', id: n, entry: n }
	return { screen: 'missing' as const, id: 0 }
}
export const can = (role: number) => ({ manage: role === 2, write: role === 1 || role === 2 })
export const pad = (n: number) => String(n).padStart(2, '0')
export function denied(error: unknown) {
	return [401, 403, 404].includes((error as { status: number })?.status)
}
export function problem(error: unknown, zh: boolean) {
	const item = error as { status?: number; code?: number }
	if (denied(error))
		return zh
			? '已无法访问此内容。请确认账号和空间成员权限。'
			: 'This item is unavailable. Check your account and access.'
	switch (item?.code) {
		case 20101:
			return zh ? '已有更新，请对照最新版本后再保存。' : 'This item changed. Review the latest version.'
		case 20104:
			return zh
				? '图片不可用，请检查网盘和空间权限，移除或替换后再试。'
				: 'Image unavailable. Check access, remove or replace it.'
		case 20105:
			return zh ? '每篇最多引用 100 张不同的图片。' : 'Up to 100 distinct images per entry.'
		case 20106:
			return zh
				? '请使用 JPEG、PNG、GIF 或 WebP，尺寸不超过 5000 万像素。'
				: 'Use JPEG, PNG, GIF or WebP up to 50 megapixels.'
	}
	return zh
		? '未能确认操作结果，请检查网络和最新内容。'
		: 'Could not confirm the action. Check the connection and the latest version.'
}
