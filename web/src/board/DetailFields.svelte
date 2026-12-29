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
	export function prepareDescriptionNavigation() {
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
	{#if board.props.session}
		<div class="assignment-fields">
			{#if !board.props.session.guest}
				<div class={['field', { unset: !current.routine?.revision && !current.routine?.enabled }]}>
					<Routine session={board.props.session} {board} task={current} {writable} />
				</div>
				<div class={['field', { unset: !current.assignees?.length }]}>
					<Assignees session={board.props.session} task={current} lang={board.props.lang} {writable} />
				</div>
			{/if}
			{#if !board.props.session.guest || board.props.session.guest === current.project_id}
				<div class={['field', { unset: !current.labels?.length }]}>
					<TaskLabels
						session={board.props.session}
						lang={board.props.lang}
						task={current}
						writable={writable && (!board.props.session.guest || board.props.detail?.id === current.id)}
					/>
				</div>
			{/if}
		</div>
	{/if}
	<div class="task-reading">
		{#if board.props.session}
			<Description bind:this={description} {board} session={board.props.session} task={current} {writable} />
		{:else if current.description}
			<h4>{t('body')}</h4>
			<Document html={current.description} />
		{/if}
		<Links {board} task={current} {select} prepareNavigation={prepareDescriptionNavigation} />
	</div>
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
	.assignment-fields,
	.field,
	.task-reading {
		display: contents;
	}
	h4 {
		border-top: 1px solid var(--line);
		padding-top: 1rem;
		font-size: 0.9rem;
	}
	@media (max-width: 600px) {
		.assignment-fields:has(:global(button), :global(strong)) {
			display: flex;
			flex-wrap: wrap;
			align-items: start;
			gap: 4px;
			border-block-start: 1px solid var(--line);
			padding-block-start: 3px;
		}
		.field:has(:global(button), :global(strong)) {
			display: block;
			flex: 1 1 100%;
			min-inline-size: 0;
		}
		.field.unset {
			flex: 1 1 5em;
			max-inline-size: 100%;
		}
		.field:has(:global(button[aria-expanded='true'])) {
			flex-basis: 100%;
		}
		.field.unset > :global(.summary),
		.field.unset > :global(.assignment),
		.field.unset > :global(.applied) {
			border: 0;
			margin: 0;
			padding: 0;
		}
		.field.unset :global(.assignment .ba-row > :is(svg, strong)),
		.field.unset :global(.applied > :is(svg, strong)) {
			display: none;
		}
		.field :global(button:is(.ba-control, .action, .icon-key)) {
			min-block-size: 44px;
			min-inline-size: 44px;
			max-inline-size: 100%;
			white-space: normal;
		}
		.field.unset :global(.summary > button),
		.field.unset :global(.assignment .ba-row > button),
		.field.unset :global(.applied > .action) {
			inline-size: 100%;
			padding-inline: 4px;
			font-size: 0.8125rem;
		}
		.task-reading :global(.description) {
			border-block-start: 1px solid var(--line);
			margin-block: 6px 12px;
		}
		.task-reading :global(.description > .commands:first-child) {
			margin-block: 0;
		}
		.task-reading :global(.links) {
			margin-block-start: 4px;
		}
	}
	@media (min-width: 400px) and (max-width: 600px) {
		.field.unset:has(> :global(.summary)) {
			flex-basis: 10em;
		}
		.field.unset:has(> :global(.assignment)) {
			flex-basis: 7em;
		}
	}
</style>
