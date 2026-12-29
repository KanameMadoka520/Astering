import type { Lang, ProjectView } from '../board/types'
import { localize } from '../i18n/messages.svelte'
import { columns, fieldFor, fields, type Column, type Field } from './filters'

const fieldMessages: Partial<Record<Field, string>> = {
	title: 'task.attributes.title',
	done: 'task.attributes.done',
	priority: 'task.attributes.priority',
	due_date: 'task.attributes.dueDate',
	start_date: 'task.attributes.startDate',
	end_date: 'task.attributes.endDate',
	percent_done: 'task.attributes.percentDone',
	done_at: 'task.attributes.doneAt',
	created: 'task.attributes.created',
	updated: 'task.attributes.updated',
}

const columnMessages: Partial<Record<Column, string>> = {
	project: 'task.attributes.project',
	labels: 'task.attributes.labels',
	assignees: 'task.attributes.assignees',
	commentCount: 'task.attributes.commentCount',
	createdBy: 'task.attributes.createdBy',
}

export function fieldLabel(field: Field, lang: Lang) {
	const fallback = fields[field][lang === 'zh-CN' ? 0 : 1]
	const message = fieldMessages[field]
	return message ? localize(message, fallback) : fallback
}

export function columnLabel(column: Column, lang: Lang) {
	const field = fieldFor(column)
	if (field) return fieldLabel(field, lang)
	const fallback = columns[column][lang === 'zh-CN' ? 0 : 1]
	const message = columnMessages[column]
	return message ? localize(message, fallback) : fallback
}

const viewNames = {
	table: ['表格', 'Table', 'project.table.title'],
	list: ['列表', 'List', 'project.list.title'],
	kanban: ['看板', 'Kanban', 'project.kanban.title'],
	gantt: ['甘特图', 'Gantt', 'project.gantt.title'],
} as const

export function labelFor(view: ProjectView, lang: Lang) {
	const kind = view.view_kind
	const name = view.title?.trim()
	if (!kind) return name || '#' + view.id
	const [zh, en, key] = viewNames[kind]
	if (!name || name.toLowerCase() === kind || name === zh || name === en)
		return localize(key, lang === 'zh-CN' ? zh : en)
	return name
}
