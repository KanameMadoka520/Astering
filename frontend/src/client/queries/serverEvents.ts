import {
	useMutation,
	type QueryClient,
	type QueryKey,
} from '@tanstack/vue-query'
import type {TimeEntry} from '@/client/generated'
import {contextMutationOptions} from './contextMutation'
import {aiConnectionKeys, refreshConnectionChoices} from './aiConnectionEvents'
import {
	cachedTaskIdOf,
	normalizeTimeEntry,
	patchTimeEntry,
	removeTimeEntry,
	timeEntryKeys,
	type TimeEntryResponse,
} from './timeEntries'
import {notificationKeys} from './notifications'
import {projectKeys} from './projects'
import {commentKeys} from './comments'
import {taskKeys} from './tasks'
import {
	invalidateTaskMembership,
	taskQueryKeys,
} from './taskCache'

export const CACHE_EVENTS = [
	'ai.connections.changed',
	'timer.created',
	'timer.updated',
	'timer.deleted',
	'notification.created',
] as const

export type ServerCacheEventName = typeof CACHE_EVENTS[number]

type TimerEvent = 'timer.created' | 'timer.updated' | 'timer.deleted'
export type ServerCacheEvent =
	| {
		kind: TimerEvent,
		entry: TimeEntryResponse,
	}
	| {
		kind: 'notifications',
		taskId?: number,
		projects?: true,
	}
	| {
		kind: 'subscribed',
		since: number,
	}
	| {kind: 'reconnect'}
	| {kind: 'ai-connections'}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null
}

export function parseServerCacheEvent(
	event: ServerCacheEventName,
	data: unknown,
	currentUserId: number | undefined,
): ServerCacheEvent | null {
	if (!isRecord(data)) return null
	if (event === 'ai.connections.changed') {
		return currentUserId && data.user_id === currentUserId ? {kind: 'ai-connections'} : null
	}
	if (event === 'timer.created' || event === 'timer.updated' || event === 'timer.deleted') {
		if (currentUserId === undefined || data.user_id !== currentUserId) return null
		if (typeof data.id !== 'number' || data.id <= 0) return null
		if (data.task_id !== undefined && data.task_id !== null && typeof data.task_id !== 'number') return null
		return {
			kind: event,
			entry: normalizeTimeEntry(data as TimeEntry),
		}
	}
	if (event === 'notification.created') {
		const task = data.name === 'task.comment' && isRecord(data.notification) ? data.notification.task : undefined
		const taskId = isRecord(task) && typeof task.id === 'number' && task.id > 0 ? task.id : undefined
		if (taskId === undefined && !(typeof data.id === 'number' && data.id > 0)) return null
		return {
			kind: 'notifications',
			taskId,
			// Only the new member gets this notification, and the team may open projects for them.
			...(data.name === 'team.member.added' ? {projects: true as const} : {}),
		}
	}
	return null
}

const startsWith = (key: QueryKey, prefix: readonly unknown[]) => prefix.every((part, index) => key[index] === part)
const isTaskDetailKey = (key: QueryKey) => startsWith(key, taskKeys.details)

const SUBSCRIBE_SWEEP_KEYS = [
	...aiConnectionKeys,
	notificationKeys.all,
	timeEntryKeys.all,
	commentKeys.all,
	taskKeys.details,
]

// Only collections that already hold the task can have gone stale; its own detail key is invalidated anyway.
// Invalidating a query whose first read is still in flight only joins that read, which may predate the
// event and would then be committed as fresh. Cancel such reads (nothing is on screen yet) and refetch.
async function refetchComments(client: QueryClient, taskId: number): Promise<void> {
	await Promise.all(client.getQueryCache().findAll({queryKey: commentKeys.task(taskId)})
		.filter(query => query.state.fetchStatus === 'fetching' && query.state.data === undefined)
		.map(query => client.cancelQueries({queryKey: query.queryKey, exact: true})))
	await client.invalidateQueries({queryKey: commentKeys.task(taskId)})
}

async function invalidateCachedTask(client: QueryClient, taskId: number | undefined): Promise<void> {
	if (!taskId) return
	const heldByCollection = taskQueryKeys(client, taskId).some(key => !isTaskDetailKey(key))
	await Promise.all([
		client.invalidateQueries({queryKey: taskKeys.detail(taskId)}),
		...(heldByCollection ? [invalidateTaskMembership(client)] : []),
	])
}

export function serverCacheEventMutationOptions() {
	return contextMutationOptions({
		mutationFn: async (event: ServerCacheEvent) => event,
		onSettled: (event, client) => {
			if (event.kind === 'ai-connections') return refreshConnectionChoices(client)
			if ('entry' in event) {
				// The payload carries only the new task, so a reassignment would leave the old one's count stale.
				const previousTaskId = event.kind === 'timer.updated' ? cachedTaskIdOf(client, event.entry.id) : undefined
				if (event.kind === 'timer.deleted') removeTimeEntry(client, event.entry.id)
				else patchTimeEntry(client, event.entry)
				return Promise.all([
					// Whether a new entry belongs to a server-filtered list cannot be decided from the payload.
					...(event.kind === 'timer.created' ? [client.invalidateQueries({queryKey: timeEntryKeys.lists})] : []),
					invalidateCachedTask(client, event.entry.task_id),
					...(previousTaskId === event.entry.task_id ? [] : [invalidateCachedTask(client, previousTaskId)]),
				])
			}
			if (event.kind === 'notifications') {
				const taskId = event.taskId
				return Promise.all([
					client.invalidateQueries({queryKey: notificationKeys.all}),
					...(event.projects ? [client.invalidateQueries({queryKey: projectKeys.list()})] : []),
					...(taskId === undefined ? [] : [
						refetchComments(client, taskId),
						invalidateCachedTask(client, taskId),
					]),
				])
			}
			if (event.kind === 'subscribed') {
				// Data that arrived before the subscribe frames went out may have missed an event nobody saw.
				return client.invalidateQueries({
					predicate: query => query.state.dataUpdatedAt > 0
						&& query.state.dataUpdatedAt < event.since
						&& SUBSCRIBE_SWEEP_KEYS.some(prefix => startsWith(query.queryKey, prefix)),
				})
			}
			return Promise.all([
				refreshConnectionChoices(client),
				client.invalidateQueries({queryKey: timeEntryKeys.all}),
				client.invalidateQueries({queryKey: notificationKeys.all}),
				client.invalidateQueries({queryKey: commentKeys.all}),
				client.invalidateQueries({queryKey: taskKeys.details}),
				invalidateTaskMembership(client),
			])
		},
		toastError: () => false,
	})
}

export function useServerCacheEventMutation() {
	return useMutation(serverCacheEventMutationOptions())
}
