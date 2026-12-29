<script lang="ts">
	import { Paperclip } from '@lucide/svelte'
	import type { Card } from './hierarchy'
	import type { BoardModel } from './model.svelte'
	import TaskRead from '../tasks/TaskRead.svelte'
	import { instance } from '../core/instance'
	import Description from '../tasks/Description.svelte'
	import Document from '../editor/Document.svelte'
	import Routine from '../tasks/Routine.svelte'
	import Assignees from '../tasks/Assignees.svelte'
	import TaskLabels from '../labels/TaskLabels.svelte'
	import Files from '../tasks/Files.svelte'
	import Discussion from '../tasks/Discussion.svelte'
	import TaskActions from '../tasks/TaskActions.svelte'
	import Links from './Links.svelte'
	let {
		board,
		current,
		select,
		writable,
		editing,
	}: {
		board: BoardModel
		current: Card
		select: (card: Card) => void
		writable: boolean
		editing: boolean
	} = $props()
	const features = instance()
	let description = $state<ReturnType<typeof Description>>()
	export async function prepareDescriptionNavigation() {
		return description?.prepareNavigation() ?? true
	}
	let t = $derived(board.t)
	// A compact preview can arrive before the full, authorized task.
	// Avoid building an empty set of controls that will be replaced as
	// soon as the GET returns. Existing content remains readable meanwhile.
	let ready = $derived(
		!board.props.session ||
			board.props.detail?.id === current.id ||
			current.description ||
			current.comment_count ||
			current.is_unread ||
			current.comments?.length ||
			current.attachments?.length ||
			current.assignees?.length ||
			current.labels?.length ||
			current.routine?.enabled ||
			Object.values(current.related_tasks ?? {}).some((tasks) => tasks?.length),
	)
</script>

{#if !ready}
	<p role="status">{t('loading')}</p>
{:else}
	{#if !board.mask && current.is_unread && board.props.selection === current.id && board.props.detail?.id === current.id && board.props.session && !board.props.session.guest}
		<TaskRead session={board.props.session} id={current.id} zh={board.props.lang === 'zh-CN'} />
	{/if}
	{#if board.props.session && !board.props.session.guest}
		<Routine session={board.props.session} {board} task={current} writable={!!writable} />
		<Assignees session={board.props.session} task={current} lang={board.props.lang} writable={!!writable} />
	{/if}
	{#if board.props.session && (!board.props.session.guest || board.props.session.guest === current.project_id)}
		<TaskLabels
			session={board.props.session}
			lang={board.props.lang}
			task={current}
			writable={writable && (!board.props.session.guest || board.props.detail?.id === current.id)}
		/>
	{/if}
	{#if board.props.session}
		<Description bind:this={description} {board} session={board.props.session} task={current} writable={!!writable} />
	{:else if current.description}
		<h4>{t('body')}</h4>
		<Document html={current.description} />
	{/if}
	<Links {board} task={current} {select} prepareNavigation={prepareDescriptionNavigation} />
	{#if board.props.session}
		{#if features?.data?.task_attachments_enabled !== false}<Files
				session={board.props.session}
				task={current}
				{board}
			/>{/if}
		<!-- Known comments or unread activity load alongside the task.
				     For a plain card, skip two speculative requests until its
				     details arrive. Quickly switching cards cancels just one. -->
		{#if board.props.detail?.id === current.id || current.is_unread || current.comment_count || current.comments?.length}
			<Discussion
				session={board.props.session}
				task={current}
				{board}
				allowComments={features?.data?.task_comments_enabled !== false}
			/>
		{:else}
			<p role="status">{t('loading')}</p>
		{/if}
		{#if writable}
			<TaskActions session={board.props.session} task={current} {board} {editing} />
		{/if}
	{:else if current.attachments?.length}
		<h4>{t('attachments')} · {current.attachments.length}</h4>
		{#each current.attachments as attachment}
			<p><Paperclip size={14} /> {attachment.file?.name}</p>
		{/each}
	{/if}
{/if}

<style>
	h4 {
		border-top: 1px solid var(--line);
		padding-top: 1rem;
		font-size: 0.9rem;
	}
</style>
