import type { Bucket, Project, ProjectView, Task } from '@sdk/types.gen'

export type { Bucket, Project, ProjectView, Task }
export type Lang = 'zh-CN' | 'en'

/** Remount per account session, API, project and view. The host owns the authoritative data cache. */
export interface BoardProps {
	lang: Lang
	userId: number
	identityType?: number
	canEditTask?: (task: Task) => boolean
	detail?: Task | null
	privateMode?: boolean
	onprivacy?: (privateMode: boolean) => void
	project: Project
	view: ProjectView
	buckets: Bucket[]
	selection: number | null
	onselect: (id: number | null, replace?: boolean) => void
	oncreate: (bucketId: number, title: string) => Promise<Task>
	onupdate: (task: Task, patch: Partial<Task>) => Promise<Task>
	/** 0 means after the last task. Omitted on moves that retain position. */
	onmove: (task: Task, targetBucketId: number, beforeTaskId?: number) => Promise<unknown>
	onloadmore?: (bucketId: number) => Promise<unknown>
	oncreatebucket?: (title: string) => Promise<Bucket>
	onupdatebucket?: (bucket: Bucket, patch: Partial<Bucket>) => Promise<Bucket>
	onview?: (view: ProjectView) => void
	onfavorite?: (value: boolean) => Promise<unknown>
	getcover?: (task: Task, signal: AbortSignal) => Promise<Blob>
	oncheckin?: (task: Task) => Promise<unknown>
	timezone?: string
	apiBaseUrl?: string
}
