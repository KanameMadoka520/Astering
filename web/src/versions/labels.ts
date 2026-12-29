import type { Snapshot } from './model'

// Field names and public messages adapted from the .81 projectVersions locale tables.
const fields = {
	id: ['编号', 'ID'],
	title: ['标题', 'Title'],
	description: ['描述', 'Description'],
	name: ['名称', 'Name'],
	identifier: ['项目标识', 'Identifier'],
	hex_color: ['颜色', 'Color'],
	is_completed: ['项目已完成', 'Completed project'],
	completed_at: ['完成时间', 'Completed at'],
	done: ['已完成', 'Done'],
	due_date: ['截止时间', 'Due date'],
	start_date: ['开始时间', 'Start date'],
	end_date: ['结束时间', 'End date'],
	priority: ['优先级', 'Priority'],
	percent_done: ['完成度', 'Completion'],
	position: ['排序位置', 'Position'],
	project_id: ['所属项目', 'Project'],
	task_id: ['所属任务', 'Task'],
	view_id: ['所属视图', 'View'],
	bucket_id: ['所属看板分组', 'Bucket'],
	file_id: ['原文件编号', 'Original file'],
	file_name: ['文件名', 'File name'],
	size: ['字节大小', 'Size in bytes'],
	mime: ['文件类型', 'File type'],
	labels: ['标签', 'Labels'],
	assignees: ['负责人', 'Assignees'],
	reminders: ['提醒', 'Reminders'],
	repeat_after: ['重复间隔', 'Repeat interval'],
	repeat_mode: ['重复方式', 'Repeat mode'],
	cover_image_attachment_id: ['封面附件', 'Cover attachment'],
	default_bucket_id: ['默认分组', 'Default bucket'],
	done_bucket_id: ['完成分组', 'Done bucket'],
	view_kind: ['视图类型', 'View type'],
	filter: ['筛选条件', 'Filter'],
	filter_string: ['筛选表达式', 'Filter expression'],
	sort_by: ['排序字段', 'Sort by'],
	order_by: ['排序方式', 'Sort order'],
	bucket_configuration_mode: ['分组方式', 'Bucket configuration'],
	bucket_configuration: ['分组规则', 'Bucket rules'],
	content: ['内容', 'Content'],
	body: ['正文', 'Body'],
	mode: ['模式', 'Mode'],
	enabled: ['已启用', 'Enabled'],
	url: ['链接', 'Link'],
	relation_kind: ['关联类型', 'Relation'],
	other_task_id: ['关联任务', 'Related task'],
	username: ['用户名', 'Username'],
	user_id: ['成员', 'Member'],
	label_id: ['标签编号', 'Label'],
	relative_period: ['相对时间间隔', 'Relative interval'],
	relative_to: ['相对时间基准', 'Relative to'],
	reminder: ['提醒时间', 'Reminder time'],
	created: ['创建时间', 'Created'],
	updated: ['更新时间', 'Updated'],
	limit: ['任务上限', 'Task limit'],
	position_type: ['排序类型', 'Position type'],
	index: ['序号', 'Index'],
	is_favorite: ['收藏', 'Favorite'],
	parent_project_id: ['父项目', 'Parent project'],
	content_hash: ['内容指纹', 'Content fingerprint'],
	is_archived: ['已归档', 'Archived'],
	announcement: ['公告', 'Announcement'],
	checklist: ['清单', 'Checklist'],
	time: ['时间', 'Time'],
	timezone: ['时区', 'Time zone'],
	recurrence: ['重复规则', 'Recurrence'],
	repeat_from_current_date: ['按完成时间重复', 'Repeat from completion'],
	done_at: ['完成时间', 'Completion time'],
	cover_image: ['封面图片', 'Cover image'],
	background_file_id: ['背景文件', 'Background file'],
	default_view_id: ['默认视图', 'Default view'],
	is_default: ['默认', 'Default'],
	rank: ['顺序', 'Order'],
	value: ['值', 'Value'],
	type: ['类型', 'Type'],
	text: ['文字', 'Text'],
	attachments: ['附件', 'Attachments'],
	relations: ['关联', 'Relations'],
	routine: ['周期规则', 'Routine'],
	settings: ['设置', 'Settings'],
	task_position: ['任务排序', 'Task position'],
	project_view_id: ['所属视图', 'View'],
	include_nulls: ['包括未设置值', 'Include unset values'],
	order: ['顺序', 'Order'],
	kind: ['类型', 'Kind'],
	email: ['邮箱', 'Email'],
	bytes: ['字节大小', 'Size in bytes'],
	all_day: ['全天', 'All day'],
	all_day_start: ['全天开始日期', 'All-day start'],
	all_day_end: ['全天结束日期（不含）', 'All-day end (exclusive)'],
	other_id: ['关联内容', 'Related item'],
	background_blur_hash: ['背景预览', 'Background preview'],
	repeat_return_mode: ['重复后的分组方式', 'Bucket after repeating'],
	repeat_return_bucket_id: ['重复后返回的分组', 'Bucket after repeating'],
	period: ['日历周期', 'Calendar period'],
	paused: ['已暂停', 'Paused'],
	reset_hour: ['周期开始小时', 'Period start hour'],
	reset_minute: ['周期开始分钟', 'Period start minute'],
	week_start: ['每周开始日', 'Week starts on'],
	month_day: ['每月开始日', 'Day of month'],
	target: ['周期目标', 'Period target'],
	unit: ['单位', 'Unit'],
	s: ['搜索', 'Search'],
	filter_include_nulls: ['包括未设置值', 'Include unset values'],
	filter_timezone: ['筛选时区', 'Filter time zone'],
	filter_concat: ['筛选组合', 'Filter combination'],
	sort_order: ['排序方向', 'Sort direction'],
	page: ['页码', 'Page'],
	per_page: ['每页数量', 'Items per page'],
	max: ['最大值', 'Maximum'],
	creator_id: ['任务创建人', 'Task creator'],
	created_by_id: ['附件上传者', 'Attachment uploader'],
	calendar_uid: ['日历标识', 'Calendar identity'],
} as const
const values = {
	view_kind: {
		list: ['列表', 'List'],
		gantt: ['甘特图', 'Gantt'],
		table: ['表格', 'Table'],
		kanban: ['看板', 'Kanban'],
	},
	bucket_configuration_mode: {
		none: ['无分组', 'No buckets'],
		manual: ['手动分组', 'Manual buckets'],
		filter: ['筛选分组', 'Filter buckets'],
	},
	repeat_mode: {
		'0': ['固定间隔', 'Fixed interval'],
		'1': ['每月', 'Monthly'],
		'2': ['从完成时间开始', 'From completion'],
	},
	period: {
		daily: ['每日', 'Daily'],
		weekly: ['每周', 'Weekly'],
		monthly: ['每月', 'Monthly'],
	},
	repeat_return_mode: {
		default: ['默认分组', 'Default bucket'],
		keep: ['保留当前分组', 'Keep current bucket'],
		bucket: ['指定分组', 'Chosen bucket'],
	},
} as const
const kinds = {
	daily: ['每日自动保存', 'Daily checkpoint'],
	manual: ['命名保存点', 'Named checkpoint'],
	before_restore: ['恢复前自动保存', 'Before restore'],
	restored: ['恢复后内容', 'Restored content'],
} as const
const errors = {
	project_version_archived: [
		'恢复内容前，请先明确取消项目归档。',
		'Unarchive this project explicitly before restoring its content.',
	],
	project_version_stale_preview: [
		'预览后项目又发生了变化，请核对最新差异后重新确认。',
		'The project changed after this preview. Review the latest differences and confirm again.',
	],
	project_version_task_moved: [
		'保存过的某个任务已移到其他项目，本次恢复不会把它移回，也不会展示它现在的内容。',
		'A saved task now belongs to another project. This restore cannot move it back or reveal its current content.',
	],
	project_version_view_moved: [
		'保存过的某个视图现在属于其他项目，请先解决该冲突。',
		'A saved view now belongs to another project. Resolve that conflict before restoring.',
	],
	project_version_bucket_moved: [
		'保存过的某个看板分组现在属于其他项目，请先解决该冲突。',
		'A saved bucket now belongs to another project. Resolve that conflict before restoring.',
	],
	project_version_file_missing: [
		'某个原文件已不可用或正在永久删除，文件恢复可用前无法继续恢复。',
		'An original file is unavailable or being permanently deleted. Restore cannot continue until the file is available.',
	],
	project_version_label_missing: [
		'保存过的某个标签已不存在，请先解决该冲突。',
		'A saved label no longer exists. Resolve that conflict before restoring.',
	],
	project_version_member_missing: [
		'保存过的某个负责人已不再适用于此项目，请先解决该冲突。',
		'A saved assignee is no longer available to this project. Resolve that conflict before restoring.',
	],
	project_version_missing: [
		'这个保存点或原文件已不可用，请重新加载保存点列表。',
		'This checkpoint or original file is no longer available. Refresh the checkpoint list.',
	],
	project_version_invalid: [
		'请检查保存点名称和确认内容后再试。',
		'Check the checkpoint name and confirmation values, then try again.',
	],
	project_version_request_conflict: [
		'这个请求编号已用于其他操作，请关闭窗口，重新打开后再试。',
		'This request ID belongs to another action. Close and reopen the dialog before trying again.',
	],
	project_version_conflict: [
		'项目内容已变化，请重新预览并解决冲突后再恢复。',
		'The project changed. Refresh the preview and resolve its conflicts before restoring.',
	],
	project_version_corrupt: [
		'无法核验已保存的内容，没有发生部分恢复，请让管理员检查此保存点。',
		'The saved content could not be verified. Nothing was partially restored; ask an administrator to inspect this checkpoint.',
	],
	project_version_verification: [
		'恢复核验未通过，事务已回滚，项目没有发生部分恢复。',
		'Restore verification did not pass. The transaction was rolled back and the project was not partially restored.',
	],
	project_version_identifier_unavailable: [
		'此保存点中的标识已被本项目之外的内容占用。请先解决冲突，再恢复。',
		'An identifier from this checkpoint is already in use outside this project. Resolve that conflict before restoring.',
	],
	project_version_label_unavailable: [
		'某个历史标签已不再与本项目共享。请先请标签所有者通过正常的项目共享或添加操作提供访问，再恢复。',
		'A saved label is no longer shared with this project. Ask its owner to share or attach it through the usual project controls before restoring.',
	],
	project_version_assignee_unavailable: [
		'某个历史负责人当前已无法访问本项目。请先调整当前项目成员，再恢复。',
		'A saved assignee is no longer available to this project. Update current membership before restoring.',
	],
	project_version_schema: [
		'该保存点使用的记录格式不受当前版本支持。',
		'The current version cannot read this snapshot format.',
	],
	project_version_too_large: ['保存点过大，无法处理。', 'This snapshot is too large to process.'],
	project_version_busy: [
		'当前正在处理其他版本。请稍后再试。',
		'The history service is busy. Try again shortly.',
	],
} as const
const operations = {
	add: ['将恢复', 'Will restore'],
	update: ['将更新', 'Will update'],
	remove: ['将移除', 'Will remove'],
} as const
const entities = {
	project: ['项目', 'Project'],
	task: ['任务', 'Task'],
	view: ['视图', 'View'],
	bucket: ['看板分组', 'Bucket'],
	attachment: ['附件', 'Attachment'],
	relation: ['关联', 'Relation'],
	position: ['排序', 'Position'],
	routine: ['周期规则', 'Routine'],
	announcement: ['公告', 'Announcement'],
	assignee: ['负责人', 'Assignee'],
	label: ['标签', 'Label'],
	reminder: ['提醒', 'Reminder'],
} as const
import type { Lang } from '../board/types'
import { formatDate } from '../drive/model'
type Labels = Record<string, readonly [string, string]>
function pick(set: Labels, key: string | undefined, zh: boolean) {
	return key && Object.hasOwn(set, key) ? set[key][zh ? 0 : 1] : undefined
}
export const kindName = (kind: string | undefined, zh: boolean) =>
	pick(kinds, kind, zh) ?? (zh ? '保存点' : 'Snapshot')

// Both .81 and 3.0 store a stable, machine-generated prefix. Only translate
// that outer prefix. The source name can itself be handwritten in any language.
export function snapshotTitle(
	point: Pick<Snapshot, 'name' | 'kind' | 'restored_from_version_id'>,
	zh: boolean,
) {
	const { name, kind, restored_from_version_id: source } = point
	if (!zh || !source || source < 1) return name
	if (kind === 'restored') return name.replace(/^Restored(?= · #[1-9]\d* · )/, '已恢复')
	if (kind === 'before_restore') return name.replace(/^Before restore(?= · #[1-9]\d* · )/, '恢复前')
	return name
}
export const entityName = (kind: string | undefined, zh: boolean) =>
	pick(entities, kind, zh) ?? (zh ? '其他' : 'Other')
export const operationName = (name: string | undefined, zh: boolean) =>
	pick(operations, name, zh) ?? (zh ? '查看' : 'Inspect')
export const faultText = (detail: string | undefined, zh: boolean) => pick(errors, detail, zh)
export function fieldName(key: string, kind: string, zh: boolean) {
	const actual =
		key === 'other_id'
			? kind === 'assignee'
				? 'user_id'
				: kind === 'label'
					? 'label_id'
					: 'other_task_id'
			: key
	return pick(fields, actual, zh) ?? (zh ? '其他设置' : 'Other setting')
}
export function knownField(key: string) {
	return (
		!['updated', 'is_favorite', 'is_archived', 'content_hash'].includes(key) &&
		(Object.hasOwn(fields, key) || key === 'other_id')
	)
}
export function formatValue(
	v: unknown,
	field: string,
	kind: string,
	lang: Lang,
	zone: string,
	depth = 0,
): string {
	const zh = lang === 'zh-CN'
	if (
		v === null ||
		v === undefined ||
		v === '' ||
		(Array.isArray(v) && v.length === 0) ||
		(typeof v === 'string' && v.startsWith('0001-01-01'))
	)
		return zh ? '未设置' : 'Not set'
	if (typeof v === 'boolean') return v ? (zh ? '是' : 'Yes') : zh ? '否' : 'No'
	if (depth > 10) return '…'
	if (Array.isArray(v))
		return v.map((value) => formatValue(value, '', kind, lang, zone, depth + 1)).join(' · ')
	if (typeof v === 'object')
		return (
			Object.entries(v)
				.filter(([key]) => knownField(key))
				.map(
					([key, value]) =>
						fieldName(key, kind, zh) + ' ' + formatValue(value, key, kind, lang, zone, depth + 1),
				)
				.join(' · ') || (zh ? '其他设置' : 'Other setting')
		)
	if (Object.hasOwn(values, field)) {
		const rendered = pick(values[field as keyof typeof values], String(v), zh)
		if (rendered) return rendered
	}
	if (typeof v === 'number' && field === 'percent_done') return Math.round(v * 100) + '%'
	if (
		typeof v === 'string' &&
		(/(?:date|_at|reminder)$/.test(field) || field === 'created') &&
		Number.isFinite(Date.parse(v))
	)
		return formatDate(v, lang, zone, true)
	return String(v)
}
