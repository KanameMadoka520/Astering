import { cameraHint } from '../core/cameraPhoto'
import type { DriveFile, DriveListData, DriveUsage, DriveChangeWritable } from '@sdk/types.gen'
import type { Lang } from '../board/types'
import { mealLocation } from '../wellness/links'
import { localize } from '../i18n/messages.svelte'

export type Entry = DriveFile & {
	file_id: number
	revision: number
	category: string
	pinned: boolean
	file: NonNullable<DriveFile['file']> & { name: string }
}
export const pageSize = 60
export const positive = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n > 0
export function entry(raw: DriveFile): Entry {
	if (
		!positive(raw.file_id) ||
		!positive(raw.revision) ||
		!raw.file ||
		typeof raw.file.name !== 'string' ||
		(raw.file.id !== undefined && raw.file.id !== raw.file_id)
	)
		throw new Error('Invalid drive file')
	return {
		...raw,
		file_id: raw.file_id,
		revision: raw.revision,
		pinned: raw.pinned === true,
		category: raw.category ?? '',
		file: { ...raw.file, name: raw.file.name },
	}
}
export function batchEntries(items: Entry[]) {
	if (!items.length || items.length > pageSize || new Set(items.map((f) => f.file_id)).size !== items.length)
		throw new Error('Invalid selection')
	return items.map(entry)
}
const decimals = [0, 1].map((maximumFractionDigits) => new Intl.NumberFormat('en', { maximumFractionDigits }))
const dates = new Map<string, Intl.DateTimeFormat>()
export function size(bytes?: number) {
	if (bytes === undefined || !Number.isFinite(bytes) || bytes < 0) return '—'
	let n = bytes
	const units = ['B', 'KiB', 'MiB', 'GiB', 'TiB', 'PiB']
	let i = 0
	while (n >= 1024 && i < units.length - 1) {
		n /= 1024
		i++
	}
	return decimals[i === 0 ? 0 : 1].format(n) + ' ' + units[i]
}
export const trashed = (item: Entry) => Boolean(item.purging || Date.parse(item.trashed_at ?? '') > 0)
export function formatDate(value: string | undefined, lang: Lang, zone: string, clock = false) {
	const t = Date.parse(value ?? '')
	if (!Number.isFinite(t) || t <= 0) return '—'
	const key = lang + '/' + zone + '/' + clock
	const known = dates.get(key)
	if (known) return known.format(t)
	if (dates.size >= 12) dates.clear()
	const fmt = new Intl.DateTimeFormat(lang, {
		timeZone: zone,
		year: 'numeric',
		month: '2-digit',
		day: '2-digit',
		...(clock ? { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' as const } : {}),
	})
	dates.set(key, fmt)
	return fmt.format(t)
}
export const canPreview = (item: Entry) =>
	!item.purging &&
	(/^image\/(png|jpe?g|gif|webp|bmp|tiff)$/i.test(item.file.mime ?? '') ||
		cameraHint(item.file.mime, item.file.name))
export const imageInput = (file: File) => /^image\/(jpeg|png|webp|bmp)$/i.test(file.type)
export function titleValid(name: string) {
	const value = name.trim()
	return (
		value !== '' &&
		value !== '.' &&
		value !== '..' &&
		Array.from(value).length <= 255 &&
		!/[\p{Cc}\\/]/u.test(value)
	)
}
export function safeName(name: string) {
	const clean = name.trim().replace(/[\p{Cc}\u202A-\u202E\u2066-\u2069\\/]/gu, '_')
	return titleValid(clean) ? clean : 'file'
}
export function kindOf(entry: Entry) {
	const type = entry.file.mime?.toLowerCase().split(';')[0] ?? ''
	if (entry.file_type === 'archive') return 'ZIP'
	if (entry.file_type === 'document' && /zip/i.test(type)) return 'DOC'
	if (type === 'application/pdf') return 'PDF'
	if (type.startsWith('image/') || cameraHint(type, entry.file.name)) return 'IMG'
	if (type.startsWith('video/')) return 'VID'
	if (type.startsWith('audio/')) return 'AUD'
	if (type.startsWith('text/')) return 'TXT'
	if (/zip|archive|rar|tar/.test(type)) return 'ZIP'
	return 'DOC'
}
export const fileTypes = {
	image: ['图片', 'Images'],
	document: ['文档', 'Documents'],
	archive: ['压缩包', 'Archives'],
	video: ['视频', 'Videos'],
	audio: ['音频', 'Audio'],
	other: ['其他', 'Other'],
} as const
export type FileType = keyof typeof fileTypes
export function fileType(raw: string | null): FileType | undefined {
	return raw && Object.hasOwn(fileTypes, raw) ? (raw as FileType) : undefined
}
const origins = {
	unknown: ['历史来源未记录', 'Earlier upload · origin unknown'],
	drive: ['个人网盘', 'Personal Drive'],
	temporary: ['暂存区', 'Temporary'],
	task: ['任务附件', 'Task'],
	project: ['项目封面', 'Project cover'],
	chat: ['阿罗娜对话', 'Arona chat'],
	compass: ['星图', 'Compass'],
	avatar: ['头像', 'Avatar'],
	import: ['导入', 'Import'],
	copy: ['项目或任务副本', 'Project or task copy'],
	wellness: ['休养生息', 'Wellness'],
} as const
export type Origin = keyof typeof origins
export const originKinds = Object.keys(origins) as Origin[]
export function originKind(value: string | null): Origin | undefined {
	return value && Object.hasOwn(origins, value) ? (value as Origin) : undefined
}
export function originName(kind: Origin, zh: boolean) {
	const label = origins[kind][zh ? 0 : 1]
	return kind === 'wellness' ? localize('voiceNav.pages.wellness', label) : label
}
export function originLabel(item: Entry, zh: boolean) {
	return originName(originKind(item.origin_kind ?? null) ?? 'unknown', zh)
}
export function sourceCaption(item: Entry, zh: boolean) {
	if (!item.origin_kind || item.origin_kind === 'unknown') {
		const hints = item.current_areas?.map((area) => {
			if (area === 'project') return zh ? '项目' : 'Project'
			const kind = originKind(area)
			return kind ? originName(kind, zh) : ''
		}).filter(Boolean)
		return hints?.length ? (zh ? '现用 · ' : 'Used in · ') + hints.join(zh ? '、' : ', ') : originLabel(item, zh)
	}
	return (zh ? '来自' : 'Via ') + originLabel(item, zh) + (item.origin_title ? ' · ' + item.origin_title : '')
}
export function originLink(item: Entry) {
	if (item.origin_kind === 'wellness' && item.origin_url) return mealLocation(item.origin_url)
	return item.origin_url && /^\/(tasks|projects)\/[1-9]\d*$/.test(item.origin_url) ? item.origin_url : undefined
}
export type Scope = 'all' | 'pinned' | 'trash' | 'temporary' | 'orphan' | 'team'
export type Filter = {
	page: number
	search: string
	category: string
	mode: Scope
	images: boolean
	file?: number
	type?: FileType
	origin?: Origin
	project?: number
}
export function legacyChatScope(filter: Filter) {
	return filter.mode === 'all' && !filter.file && (!filter.origin || filter.origin === 'chat')
}
export function criteria(params: URLSearchParams, images = false): Filter {
	const page = Number(params.get('page')),
		file = Number(params.get('file'))
	const mode = params.get('view') ?? params.get('show')
	const project = Number(params.get('project'))
	return {
		page: positive(page) ? page : 1,
		search: boundedText(params.get('search') ?? '', 255),
		category: boundedText(params.get('category') ?? '', 120),
		mode: mode === 'trash' || mode === 'pinned' || mode === 'orphan' || mode === 'temporary' || mode === 'team' ? mode : 'all',
		project: mode === 'team' && positive(project) ? project : undefined,
		images: images || (!params.has('type') && params.get('images') === 'true'),
		type: images ? undefined : fileType(params.get('type')),
		origin: originKind(params.get('origin')),
		file: positive(file) ? file : undefined,
	}
}
export function pathFor(f: Filter) {
	const q = new URLSearchParams()
	if (f.mode !== 'all') q.set(f.mode === 'pinned' || f.mode === 'trash' ? 'show' : 'view', f.mode)
	if (f.mode === 'team' && f.project) q.set('project', String(f.project))
	if (f.type) q.set('type', f.type)
	else if (f.images) q.set('images', 'true')
	if (f.origin) q.set('origin', f.origin)
	if (f.file) q.set('file', String(f.file))
	if (f.search) q.set('search', f.search)
	if (f.category) q.set('category', f.category)
	if (f.page > 1) q.set('page', String(f.page))
	return '/drive' + (q.size ? '?' + q : '')
}
export function toQuery(f: Filter): NonNullable<DriveListData['query']> {
	return f.file
		? { file_id: f.file, trash: f.mode === 'trash' }
		: {
				page: f.page,
				category: f.category,
				search: f.search,
				images: f.images,
				pinned: f.mode === 'pinned',
				trash: f.mode === 'trash',
				...(f.mode === 'temporary' && { temporary: true }),
				...(f.mode === 'orphan' && { orphan: true }),
				...(f.type && { file_type: f.type }),
				...(f.origin && { origin: f.origin }),
			}
}
export function locationFor(usage: DriveUsage) {
	const url = usage.url
	if (!url || usage.restricted) return
	if (usage.kind === 'wellness') return mealLocation(url)
	const allowed =
		/^\/(?:tasks\/\d+|projects\/\d+(?:\/versions\?version=\d+)?|user\/settings\/avatar|ai\?chat=[a-zA-Z0-9-]+|compass\/(?:entries\/\d+(?:\/history)?|spaces\/\d+\/settings))$/
	return allowed.test(url) ? url : undefined
}
export const usageLabels = {
	protected: ['受保护的引用', 'Protected reference'],
	attachment: ['任务附件', 'Task attachment'],
	task_cover: ['任务封面', 'Task cover'],
	project_cover: ['项目封面', 'Project cover'],
	project_history: ['项目历史版本', 'Project version'],
	avatar: ['头像', 'Avatar'],
	chat: ['阿罗娜对话', 'Arona chat'],
	chat_draft: ['聊天草稿', 'Chat draft'],
	compass_entry: ['星图条目', 'Compass entry'],
	compass_background: ['星图背景', 'Space background'],
	compass_history: ['星图版本', 'Compass revision'],
	compass_trash: ['星图回收站', 'Compass trash'],
} as const
export function usageLabel(kind: DriveUsage['kind'], zh: boolean, fallback: string) {
	if (kind === 'wellness') return localize('drive.mealEntry', zh ? '餐食打卡' : 'Meal entry')
	return kind && Object.hasOwn(usageLabels, kind) ? usageLabels[kind][zh ? 0 : 1] : fallback
}
const reasons = {
	drive_changed: ['文件已变更，请刷新后重新选择。', 'File changed. Refresh and reselect it.'],
	drive_in_use: ['仍在使用，先解除引用。', 'File is still in use. Remove its references first.'],
	drive_missing: ['无法找到文件。', 'File unavailable.'],
	drive_storage_unavailable: [
		'暂时无法访问文件存储。请先刷新核对文件状态，再重试。',
		'Storage is temporarily unavailable. Refresh to check the file before retrying.',
	],
	drive_storage_error: [
		'存储服务未能完成操作，请检查可用空间并刷新后重试。',
		'The storage operation failed. Check free space and refresh before retrying.',
	],
	drive_trashed: ['文件已移入回收站或正在删除。', 'File is in trash or being deleted.'],
	drive_confirm: ['操作条件已变，请核对文件名和使用位置。', 'Check the file name and where it is used.'],
	drive_chat_unreadable: [
		'无法核实会话引用，请稍后重试。',
		'Unable to verify conversation references. Try again later.',
	],
	drive_purge_retry: ['清理未完成，请刷新回收站后重试。', 'Removal incomplete. Refresh trash and try again.'],
	conflict: ['文件状态有变，请刷新后重新确认。', 'File state changed. Refresh and check again.'],
	denied: ['当前账号无权操作。', 'This account does not have access.'],
	tooLarge: ['文件超过服务器大小限制。', 'File exceeds the server limit.'],
	busy: ['服务器繁忙，请稍后再试。', 'Server busy. Try again later.'],
	refused: ['请求未成功，请检查文件后重试。', 'Request rejected. Check the file and try again.'],
	verify: ['无法核实使用位置，已跳过。', 'Could not check references. Skipped.'],
	unavailable: ['无法读取，请稍后再试。', 'Could not load. Try again later.'],
	unknown: [
		'未收到可靠回执，请先刷新核对，避免重复提交。',
		'No reliable receipt. Refresh and check before retrying.',
	],
} as const
export type Reason = keyof typeof reasons
export function failure(e: unknown, write = true): Reason {
	const err = e as { status?: number; detail?: string; code?: number }
	if (err?.detail && Object.hasOwn(reasons, err.detail)) return err.detail as Reason
	if (err?.status === 409) return 'conflict'
	if (err?.status === 401 || err?.status === 403) return 'denied'
	if (err?.status === 404) return 'drive_missing'
	if (err?.status === 413 || err?.code === 4012) return 'tooLarge'
	if (err?.status === 503 && !write) return 'busy'
	if (err?.status && err.status >= 400 && err.status < 500) return 'refused'
	return write ? 'unknown' : 'unavailable'
}
export const explain = (key: Reason, lang: Lang) => reasons[key][lang === 'zh-CN' ? 0 : 1]
export const actions = {
	stage: ['加入暂存', 'Stage'],
	unstage: ['取消暂存', 'Unstage'],
	pin: ['置顶', 'Pin'],
	unpin: ['取消置顶', 'Unpin'],
	category: ['设置分类', 'Set category'],
	trash: ['移入回收站', 'Move to trash'],
	restore: ['恢复', 'Restore'],
} as const
export type Action = keyof typeof actions
export function batchBody(item: Entry, action: Action, category: string): DriveChangeWritable {
	if (item.purging || trashed(item) !== (action === 'restore')) throw new Error('Invalid scope')
	return {
		action: action === 'trash' || action === 'restore' ? action : 'edit',
		revision: item.revision,
		pinned: action === 'pin' ? true : action === 'unpin' ? false : item.pinned,
		...((action === 'stage' || action === 'unstage') && { temporary: action === 'stage' }),
		name: item.file.name,
		category: action === 'category' ? category.trim() : item.category,
		confirm: false,
		confirm_name: '',
	}
}

// A task upload can have HTTP 201 and a per-file error. Exactly one input
// means exactly one matching receipt, never an inferred task or attachment ID.
export function receipt(result: import('@sdk/types.gen').AttachmentUploadResult, task: number) {
	if (result.errors?.length) {
		if (result.success?.length || result.errors.length !== 1) return { error: 'unknown' as const }
		return { error: result.errors[0]?.code === 4012 ? ('tooLarge' as const) : ('refused' as const) }
	}
	const item = result.success?.[0]
	if (
		result.success?.length !== 1 ||
		!item ||
		!positive(item.id) ||
		!positive(item.file?.id) ||
		item.task_id !== task ||
		!item.file?.name
	)
		return { error: 'unknown' as const }
	return { attachment: item }
}

// Both APIs count Unicode code points. HTML maxlength counts UTF-16 units.
export function boundedText(value: string, limit: number) {
	return value.length <= limit ? value : Array.from(value).slice(0, limit).join('')
}
export function pageNumber(raw: string, total: number) {
	const text = raw.trim()
	const n = Number(text)
	return /^[0-9]+$/.test(text) && positive(n) && n <= total ? n : undefined
}
export const nativeCategories = 96
export function suggestions(categories: string[], text: string) {
	if (categories.length <= nativeCategories) return categories
	const search = text.trim().toLowerCase()
	if (!search) return categories.slice(0, nativeCategories)
	const found: string[] = []
	for (const value of categories) {
		if (value.toLowerCase().includes(search)) found.push(value)
		if (found.length === nativeCategories) break
	}
	return found
}
