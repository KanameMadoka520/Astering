export type TaskDeletion = { project: number; task: number }

export const taskDeletionKey = (project: number | undefined, task: number | null) =>
	['arona-task-deletion', project, task] as const
