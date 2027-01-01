import type { TaskRelationWritable, Bucket, Project, ProjectView, Task } from '@sdk/types.gen'
import type { Rule } from '../views/rule'

export type { Bucket, Project, ProjectView, Task }
export type Lang = 'zh-CN' | 'en'

/** Remount per account session, API, project and view. The host owns the authoritative data cache. */
export type Relation = NonNullable<TaskRelationWritable['relation_kind']>
export type CheckIn = { undo?: () => Promise<unknown> }
export interface BoardProps {
	serverFilter?: { rule: Rule; active: boolean; apply: (rule?: Rule) => void }
	clean?: () => boolean
	canReload?: () => boolean
	guard?: import('../core/navigation.svelte').Navigation['guard']
	session?: import('../core/session').Session
	onproject?: (id: number) => void
	onprojectfiles?: (id: number) => void
	onlinked?: (id: number) => void
	findrelated?: (query: string, signal: AbortSignal) => Promise<Task[]>
	relate?: (from: Task, to: Task, kind: Relation, remove: boolean) => Promise<void>
	lang: Lang
	userId: number
	identityType?: number
	scope?: import('../filters/access').FilterScope
	detail?: Task | null
	retryDetail?: () => void
	privateMode?: boolean
	paused?: boolean
	onprivacy?: (privateMode: boolean) => void
	project: Project
	view: ProjectView
	buckets: Bucket[]
	selection: number | null
	anchorBucket?: number
	onselect: (id: number | null, replace?: boolean) => void
	oncreate: (bucketId: number, title: string, receiptKey?: string) => Promise<Task>
	oncreatebatch?: (bucketId: number, titles: string[], receiptKey?: string) => Promise<Task[]>
	ontaskreceipts?: (fresh: boolean) => Promise<boolean>
	onupdate: (task: Task, patch: Partial<Task>) => Promise<Task>
	/** 0 means after the last task. Omitted on moves that retain position. */
	onmove: (task: Task, targetBucketId: number, beforeTaskId?: number) => Promise<void | 'located'>
	onloadmore?: (bucketId: number) => Promise<unknown>
	oncreatebucket?: (title: string) => Promise<Bucket>
	onfindbuckets?: (title: string) => Promise<number[]>
	onrefreshbuckets?: () => Promise<unknown>
	onupdatebucket?: (bucket: Bucket, patch: Partial<Bucket>) => Promise<Bucket>
	onmanageviews?: () => void
	ondeletebucket?: (id: number) => Promise<void>
	onview?: (view: ProjectView) => void
	onfavorite?: (value: boolean) => Promise<unknown>
	getcover?: (task: Task, signal: AbortSignal) => Promise<Blob>
	oncheckin?: (task: Task) => Promise<CheckIn>
	timezone?: string
	apiBaseUrl?: string
}
