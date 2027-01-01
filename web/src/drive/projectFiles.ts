import { driveProjectFiles, driveReuseProjectFile, taskAttachmentsDownload, tasksList } from '@sdk/sdk.gen'
import type { ProjectFile, Task } from '@sdk/types.gen'
import type { Session } from '../core/session'
import { refreshTaskLists } from '../filters/access'
import { guard, invalidateDrive, saveDownload } from './service'
import { fileType, positive, type Filter } from './model'

export type SharedFile = ProjectFile & { file: ProjectFile['file'] & { id: number; name: string } }
export function sharedFile(row: ProjectFile, project?: number, file?: number): SharedFile {
	if (!positive(row.attachment_id) || !positive(row.project_id) || !positive(row.task_id) ||
		!positive(row.file?.id) || !positive(row.occurrences) || !fileType(row.file_type) ||
		!row.file.name || typeof row.file.name !== 'string' || typeof row.task_title !== 'string' ||
		typeof row.project_title !== 'string' || typeof row.can_reuse !== 'boolean' ||
		(project && row.project_id !== project) || (file && row.file.id !== file))
		throw new Error('Unverified project attachment')
	return { ...row, file: { ...row.file, name: row.file.name, id: row.file.id } }
}

const fresh = { staleTime: 0, gcTime: 0, retry: false, refetchOnWindowFocus: 'always' as const }
export function projectFiles(session: Session, filter: Filter) {
	const project = filter.project, file = filter.file
	const query = {
		page: filter.page, project_id: project, file_id: file,
		search: filter.search || undefined, file_type: filter.type,
	}
	return {
		...fresh,
		queryKey: ['drive', 'project-files', query],
		queryFn: async ({ signal }: { signal: AbortSignal }) => {
			guard(session, signal)
			const { data } = await driveProjectFiles({ client: session.client, signal, query, cache: 'no-store' })
			guard(session, signal)
			if (!Number.isSafeInteger(data.total) || data.total < 0 || !Array.isArray(data.files) || data.files.length > 60)
				throw new Error('Invalid project files page')
			return { total: data.total, files: data.files.map((value) => sharedFile(value, project, file)) }
		},
	}
}

export function projectTasks(session: Session, project: number, search: string, page: number) {
	return {
		...fresh,
		queryKey: ['drive', 'reuse-targets', project, search, page],
		queryFn: async ({ signal }: { signal: AbortSignal }) => {
			guard(session, signal)
			const direct = /^#([1-9]\d*)$/.exec(search)
			const { data } = await tasksList({
				client: session.client, signal,
				query: {
					page, per_page: 15, sort_by: ['updated'], order_by: ['desc'],
					q: direct ? undefined : search,
					filter: 'project_id = ' + project + (direct ? ' && id = ' + direct[1] : ''),
				},
			})
			guard(session, signal)
			const items = (data.items ?? []).filter((task) => positive(task.id) && task.project_id === project)
			return { items, pages: Math.max(data.total_pages || 1, 1) }
		},
	}
}

export async function receive(
	session: Session,
	item: SharedFile,
	signal: AbortSignal,
	progress: (saved: number, total: number) => void,
) {
	guard(session, signal)
	const { data } = await taskAttachmentsDownload({
		client: session.client,
		path: { task: item.task_id, attachment: item.attachment_id },
		parseAs: 'blob', signal, cache: 'no-store',
	})
	guard(session, signal)
	if (!(data instanceof Blob) || (item.file.size !== undefined && item.file.size !== data.size))
		throw new Error('Incomplete file')
	return saveDownload(session, data, item.file.name, signal, progress)
}

export async function reuse(session: Session, file: SharedFile, task: Task, signal: AbortSignal) {
	guard(session, signal)
	if (!file.can_reuse || !positive(task.id) || file.project_id !== task.project_id)
		throw new Error('Incompatible task')
	const { data } = await driveReuseProjectFile({
		client: session.client,
		signal,
		body: {
			attachment_id: file.attachment_id,
			source_task_id: file.task_id,
			file_id: file.file.id,
			project_id: file.project_id,
			task_id: task.id,
		},
	})
	guard(session, signal)
	if (!positive(data.id) || data.task_id !== task.id || data.file?.id !== file.file.id)
		throw new Error('Invalid reuse receipt')
	await Promise.all([
		invalidateDrive(session),
		refreshTaskLists(session.cache, task.project_id),
		session.cache.invalidateQueries({ queryKey: ['task', task.id] }),
		session.cache.invalidateQueries({ queryKey: ['upcoming'] }),
		session.cache.invalidateQueries({ queryKey: ['calendar-tasks'] }),
	])
	guard(session, signal)
	return data.id
}
