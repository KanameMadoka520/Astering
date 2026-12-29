import type { DatabaseNotification, Subscription } from '@sdk/types.gen'
import type { Lang } from '../board/types'

export type Entry = DatabaseNotification & { id: number }
export type Group = 'task' | 'mention' | 'project' | 'team' | 'reminder' | 'access' | 'automation' | 'other'
export type Alert = {
	id: number
	title: string
	action: string
	extra: string
	group: Group
	at: number | null
	read: boolean
	target?: string
}
export type Kind = 'task' | 'project'

function obj(value: unknown): Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: {}
}
function text(value: unknown) {
	return typeof value === 'string' ? value.trim() : ''
}
function name(value: unknown) {
	const user = obj(value)
	return text(user.name) || text(user.username)
}
export function positive(value: unknown): value is number {
	return Number.isSafeInteger(value) && (value as number) > 0
}
export function time(value: unknown) {
	if (typeof value !== 'string' || value.startsWith('0001-01-01')) return null
	const epoch = Date.parse(value)
	return Number.isFinite(epoch) ? epoch : null
}
export function entries(rows?: DatabaseNotification[] | null) {
	const seen = new Set<number>()
	return (rows ?? []).filter((entry): entry is Entry => {
		if (!positive(entry?.id) || seen.has(entry.id)) return false
		seen.add(entry.id)
		return true
	})
}
const stages = {
	running: ['执行中', 'Running'],
	succeeded: ['执行成功', 'Succeeded'],
	failed: ['执行失败', 'Failed'],
	canceled: ['已取消', 'Canceled'],
	interrupted: ['已中断', 'Interrupted'],
	needs_attention: ['需要处理', 'Needs attention'],
} as const

/** Only construct local destinations from positively validated identifiers.
 * Messages and names remain plain text, never HTML or executable routes. */
export function alertFor(item: Entry, uid: number, lang: Lang): Alert {
	const zh = lang === 'zh-CN'
	const e = obj(item.notification),
		task = obj(e.task),
		project = obj(e.project),
		team = obj(e.team),
		assignee = obj(e.assignee),
		member = obj(e.member)
	const by = name(e.doer) || (zh ? '协作者' : 'A collaborator')
	const path = positive(task.id) ? '/tasks/' + task.id : undefined
	const identifier =
		text(task.identifier).replace(/^-(\d+)$/, '#$1') || (positive(task.index) ? '#' + task.index : '')
	const title = text(task.title) || identifier || (zh ? '任务' : 'Task')
	const extra = [title === identifier ? '' : identifier, text(project.title)].filter(Boolean).join(' · ')
	const base = { id: item.id, at: time(item.created), read: time(item.read_at) !== null }
	function taskEvent(action: string, group: Group = 'task', link = true): Alert {
		return { ...base, action, title, extra, group, target: link ? path : undefined }
	}
	switch (item.name) {
		case 'task.comment': {
			const comment = obj(e.comment)
			const alert =
				e.mentioned === true
					? taskEvent(zh ? by + ' 在评论中提到了你' : by + ' mentioned you in a comment', 'mention')
					: taskEvent(zh ? by + ' 发表了评论' : by + ' commented')
			if (path && comment.task_id === task.id && positive(comment.id))
				alert.target = path + '#comment-' + comment.id
			return alert
		}
		case 'task.mentioned':
			return taskEvent(
				zh
					? by + (e.is_new === true ? ' 在新任务中提到了你' : ' 在任务中提到了你')
					: by + (e.is_new === true ? ' mentioned you in a new task' : ' mentioned you'),
				'mention',
			)
		case 'task.created':
			return taskEvent(zh ? by + ' 创建了任务' : by + ' created a task')
		case 'task.deleted':
			return taskEvent(zh ? by + ' 删除了任务' : by + ' deleted a task', 'task', false)
		case 'task.assigned': {
			const who = assignee.id === uid ? (zh ? '你' : 'you') : name(assignee) || (zh ? '成员' : 'a member')
			return taskEvent(zh ? by + ' 将任务分配给' + who : by + ' assigned the task to ' + who)
		}
		case 'task.reminder':
			return taskEvent(zh ? '任务提醒' : 'Task reminder', 'reminder')
		case 'project.created':
			return {
				...base,
				group: 'project',
				action: zh ? by + ' 创建了项目' : by + ' created a project',
				title: text(project.title) || (zh ? '新项目' : 'New project'),
				extra: '',
				target: positive(project.id) ? '/projects/' + project.id : undefined,
			}
		case 'team.member.added': {
			const who = member.id === uid ? (zh ? '你' : 'you') : name(member) || (zh ? '成员' : 'a member')
			return {
				...base,
				group: 'team',
				action: zh ? by + ' 将' + who + '加入团队' : by + ' added ' + who + ' to the team',
				title: name(team) || (zh ? '团队' : 'Team'),
				extra: '',
				target: positive(team.id) ? '/teams/' + team.id + '/edit' : undefined,
			}
		}
		case 'api_token.expiring.week':
		case 'api_token.expiring.day':
			return {
				...base,
				group: 'access',
				title: text(obj(e.api_token).title) || (zh ? 'API 令牌' : 'API token'),
				action: item.name.endsWith('day')
					? zh
						? '令牌将在明天到期'
						: 'Token expires tomorrow'
					: zh
						? '令牌即将到期'
						: 'Token expires soon',
				extra: '',
				target: '/user/settings/api-tokens',
			}
		case 'ai.automation': {
			const title = text(e.title) || (zh ? '自动化' : 'Automation')
			const key = text(e.status),
				id = text(e.automation_id),
				reminder = e.kind === 'reminder'
			const state = Object.hasOwn(stages, key) ? stages[key as keyof typeof stages][zh ? 0 : 1] : ''
			return {
				...base,
				group: reminder ? 'reminder' : 'automation',
				title,
				action: reminder
					? zh
						? '自动化提醒'
						: 'Scheduled reminder'
					: [zh ? '自动化' : 'Automation', state].filter(Boolean).join(' · '),
				extra: reminder ? text(e.message) : '',
				target: /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(id) ? '/automations/' + id : undefined,
			}
		}
		default:
			return {
				...base,
				group: 'other',
				title: zh ? '系统通知' : 'System notification',
				action: zh ? '此类型暂不支持预览' : 'Preview unavailable for this notification',
				extra: '',
			}
	}
}

export function inherited(record: Subscription | undefined | null, kind: Kind, id: number) {
	return record?.entity === 'project' && (kind === 'task' || record.entity_id !== id)
}
export function unreadCount(raw: string | null, total: number, items: Entry[]) {
	const visible = items.filter((item) => time(item.read_at) === null).length
	const n = raw && /^\d+$/.test(raw) ? Number(raw) : NaN
	if (Number.isSafeInteger(n) && n >= visible && n <= total) return { count: n, exact: true }
	return { count: visible, exact: items.length === total }
}
