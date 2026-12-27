import type {
	StorageCategory,
	StorageSelection,
	StoragePreview,
	StoragePreviewItem,
	StorageExecuteItem,
	StorageFileItem,
	StorageConversationItem,
	UserStorageFilesData,
	UserStorageConversationsData,
} from '@sdk/types.gen'
import type { Lang } from '../board/types'
import type { Session } from '../core/session'
import type { Navigation } from '../core/navigation.svelte'
export type Context = { session: Session; lang: Lang; nav: Navigation }
export type Item = StorageFileItem | StorageConversationItem
export type Selection = StorageSelection
export type Action = Selection['action']
export type Accepted = StoragePreviewItem
export type Outcome = Omit<StorageExecuteItem, 'status'> & {
	status: StorageExecuteItem['status'] | 'unknown'
	name: string
}
export type Files = Required<NonNullable<UserStorageFilesData['query']>>
export type Chats = Required<NonNullable<UserStorageConversationsData['query']>>
export type Filter = {
	tab: 'files' | 'chats'
	page: number
	search: string
	category: Files['category']
	files: Files['scope']
	chats: Chats['scope']
	running: Chats['running']
	fileOrder: Files['sort_by']
	chatOrder: Chats['sort_by']
	order: Files['order_by']
	action: Exclude<Action, 'delete'>
}
export const initial: Filter = {
	tab: 'files',
	files: 'all',
	chats: 'all',
	category: 'all',
	running: 'all',
	fileOrder: 'bytes',
	chatOrder: 'bytes',
	page: 1,
	search: '',
	order: 'desc',
	action: 'trash',
}
export const cap = 50
export const key = (item: { kind: string; id: string }) => item.kind + ':' + item.id
export const label = (item: Item) => (item.kind === 'file' ? item.name : item.title)
export const bytes = (item: Item, act: Action) =>
	item.kind === 'file' ? (act === 'clear_previews' ? item.preview_bytes : item.size) : item.bytes
export const eligible = (item: Item, act: Action) => {
	if (!item.id || !item.revision) return false
	if (item.kind === 'conversation') return act === 'delete' && !item.running && !item.compacting
	switch (act) {
		case 'clear_previews':
			return item.preview_bytes > 0
		case 'trash':
			return item.can_trash && item.in_drive && !item.trash
		case 'purge':
			return item.can_purge && item.in_drive && item.trash
		default:
			return false
	}
}
export const good = (item: Outcome) => item.status === 'completed' || item.status === 'already_done'
export function selections(items: Item[], action: Action): Selection[] {
	if (
		!items.length ||
		items.length > cap ||
		new Set(items.map(key)).size !== items.length ||
		items.some((item) => !eligible(item, action))
	)
		throw new Error('Review the selected items')
	return items.map(({ kind, id, revision }) => ({ kind, id, revision, action }))
}
const nonnegative = (n: number) => Number.isSafeInteger(n) && n >= 0
export function review(expected: Selection[], response: StoragePreview) {
	const rows = response.items ?? []
	const expires = Date.parse(response.expires_at)
	const tokens = rows.filter((v) => v.allowed).map((v) => v.token)
	if (
		!expected.length ||
		!Number.isFinite(expires) ||
		rows.length !== expected.length ||
		new Set(tokens).size !== tokens.length ||
		rows.some((row, i) => {
			const source = expected[i]
			return (
				!source ||
				key(row) !== key(source) ||
				row.action !== source.action ||
				!nonnegative(row.bytes) ||
				typeof row.allowed !== 'boolean' ||
				!nonnegative(row.expected_freed_bytes) ||
				(row.allowed &&
					(row.revision !== source.revision ||
						!row.token ||
						row.reason ||
						((row.action === 'trash' || row.action === 'purge') && !!row.usages?.length) ||
						(row.action === 'trash' && row.expected_freed_bytes !== 0)))
			)
		})
	)
		throw new Error('Invalid review')
	const total = rows.reduce((n, row) => n + (row.allowed ? row.expected_freed_bytes : 0), 0)
	if (!nonnegative(total) || total !== response.expected_freed_bytes) throw new Error('Unexpected estimate')
	return { rows, expires, total }
}
export function receipt(expected: Accepted, rows: StorageExecuteItem[] | null): Outcome {
	const item = rows?.[0]
	if (
		!item ||
		rows?.length !== 1 ||
		!expected.allowed ||
		key(item) !== key(expected) ||
		item.action !== expected.action ||
		!nonnegative(item.freed_bytes) ||
		(item.action === 'trash' && item.freed_bytes !== 0) ||
		!['completed', 'already_done', 'blocked', 'failed'].includes(item.status) ||
		(item.status !== 'completed' && item.freed_bytes !== 0)
	)
		throw new Error('Unconfirmed operation')
	return { ...item, name: expected.name }
}
export const tabAction = (filter: Filter): Action => (filter.tab === 'files' ? filter.action : 'delete')
export function inventory(filter: Filter) {
	const base = { q: filter.search.trim(), page: filter.page, per_page: 25, order_by: filter.order }
	return filter.tab === 'files'
		? {
				tab: 'files' as const,
				query: { ...base, sort_by: filter.fileOrder, category: filter.category, scope: filter.files },
			}
		: {
				tab: 'chats' as const,
				query: { ...base, sort_by: filter.chatOrder, running: filter.running, scope: filter.chats },
			}
}
export const groups: Record<string, [string, string, string]> = {
	images: ['图片', 'Images', '#3674ae'],
	video: ['视频', 'Video', '#915276'],
	audio: ['音频', 'Audio', '#b95942'],
	documents: ['文档', 'Documents', '#1a8572'],
	other: ['其他文件', 'Other files', '#62788b'],
	trash: ['回收站', 'Trash', '#c37c25'],
	previews: ['缩略图', 'Thumbnails', '#64a78d'],
	conversations: ['会话记录', 'Conversations', '#6956aa'],
	legacy_attachments: ['旧版独立附件', 'Older attachments', '#8a7047'],
	automations: ['自动化', 'Automations', '#7b8b2f'],
	settings: ['加密设置', 'Encrypted settings', '#a268ae'],
}
export const labels: Record<Action, [string, string, string, string]> = {
	trash: [
		'移入回收站',
		'Move to trash',
		'只移动未引用的网盘原件。移入回收站后仍然占用空间。',
		'Moves unused Drive originals to trash. This frees no space.',
	],
	purge: [
		'永久删除',
		'Delete permanently',
		'只可删除回收站里没有引用的原件。此操作无法撤销。',
		'Only unused originals already in trash can be deleted. This cannot be undone.',
	],
	clear_previews: [
		'清理缩略图',
		'Clear thumbnails',
		'原件及使用关系保留。下次查看时可能需要重新生成预览。',
		'Keeps originals and references. Previews may regenerate on demand.',
	],
	delete: [
		'删除会话',
		'Delete chats',
		'会话记录永久删除。网盘原件、任务附件和连接配置保留。',
		'Chat history is permanently deleted. Drive originals, task attachments and connection settings stay.',
	],
}
const why: Record<string, [string, string]> = {
	in_use: ['仍在使用，先解除引用', 'Still in use. Remove references first'],
	already_trashed: ['已在回收站', 'Already in trash'],
	conversation_busy: ['对话仍在执行或压缩', 'Running or compacting'],
	must_trash_first: ['请先移入回收站', 'Move to trash first'],
	missing_or_forbidden: ['不可访问或已移除', 'Removed or unavailable'],
	protected_original: ['受保护的原件', 'Protected original'],
	original_unverified: [
		'无法核实原件或缩略图，已保留预览。请检查存储后重试。',
		'Could not verify the original or thumbnails. Previews were kept. Check storage before retrying.',
	],
	references_unavailable: ['无法核实全部引用', 'Cannot verify all references'],
	changed: ['内容或引用有变化，请重新预览', 'Changed. Review again'],
	preview_expired: ['确认已失效，请重新预览', 'Confirmation expired. Review again'],
	invalid_selection: ['操作与所选内容不符', 'Invalid selection'],
	purge_retry: ['原件清理待重试，请刷新回收站', 'Refresh trash before retrying'],
	preview_cleanup_retry: ['缩略图清理未完成', 'Thumbnails not fully cleared'],
	purge_in_progress: ['正在删除原件', 'Deletion in progress'],
	unavailable: ['暂时不可用，请稍后重试', 'Temporarily unavailable'],
	interrupted: ['操作中断，请刷新后核对', 'Interrupted. Refresh to check'],
	request_failed: ['没有收到有效回执，请刷新核对', 'No valid receipt. Refresh to verify'],
}
export const reason = (whyCode: string, zh: boolean) =>
	Object.hasOwn(why, whyCode)
		? why[whyCode][zh ? 0 : 1]
		: zh
			? '无法清理，请重新检查'
			: 'Cannot clean. Review again'
export function category(row: StorageCategory, zh: boolean) {
	return Object.hasOwn(groups, row.id) ? groups[row.id][zh ? 0 : 1] : zh ? '未知类别' : 'Other'
}
export function isolate(id: string): Filter | undefined {
	switch (id) {
		case 'conversations':
			return { ...initial, tab: 'chats' }
		case 'trash':
			return { ...initial, files: 'trash', action: 'purge' }
		case 'previews':
			return { ...initial, category: id, fileOrder: 'preview_bytes', action: 'clear_previews' }
		case 'images':
		case 'video':
		case 'audio':
		case 'documents':
		case 'other':
			return { ...initial, category: id, files: 'active' }
	}
}
export function link(item: Item) {
	if (item.kind === 'file')
		return item.in_drive && Number.isSafeInteger(item.file_id) && item.file_id > 0
			? '/drive?file=' + item.file_id + (item.trash ? '&show=trash' : '')
			: undefined
	return /^[a-zA-Z0-9-]{1,120}$/.test(item.id) ? '/ai?chat=' + item.id : undefined
}
