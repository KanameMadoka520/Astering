<script lang="ts">
	import TaskRead from '../tasks/TaskRead.svelte'
	import Subscribe from '../notifications/Subscribe.svelte'
	import { instance } from '../core/instance'
	import { tracking } from '../time/gate'
	import { Timer, Settings2 } from '@lucide/svelte'
	import Description from '../tasks/Description.svelte'
	import Document from '../editor/Document.svelte'
	import {
		Check,
		ChevronLeft,
		ChevronRight,
		Copy,
		GitBranch,
		Paperclip,
		Pencil,
		RotateCcw,
		Target,
	} from '@lucide/svelte'
	import { tick } from 'svelte'
	import { completed, dueTime, safeColor } from './cards'
	import Routine from '../tasks/Routine.svelte'
	import Assignees from '../tasks/Assignees.svelte'
	import TaskLabels from '../labels/TaskLabels.svelte'
	import Files from '../tasks/Files.svelte'
	import Discussion from '../tasks/Discussion.svelte'
	import TaskActions from '../tasks/TaskActions.svelte'
	import Links from './Links.svelte'
	import { trail, type Card } from './hierarchy'
	import type { BoardModel } from './model.svelte'
	import Drawer from './Drawer.svelte'
	import TitleEdit from './TitleEdit.svelte'
	import Cover from './Cover.svelte'

	let {
		board,
		pageOrder,
	}: { board: BoardModel; pageOrder?: { cards: Card[]; display: Map<number, number> } } = $props()
	const tracker = tracking()
	const features = instance()
	let t = $derived(board.t)
	let task = $derived(board.detail)
	let done = $derived(task && completed(task))
	let due = $derived(task && dueTime(task))
	let editingFields = $state<number>()
	let editing = $state<number | null>(null)
	let writable = $derived(task && board.editable(task))
	let key = $derived('task:' + task?.id)
	let pending = $derived(board.pending.has(key))
	let display = $derived(task && pageOrder?.display.has(task.id) ? pageOrder.display : board.index.display)
	let parent = $derived(task && display.get(task.id))
	let path = $derived(task ? trail(board.index, task.id, display) : '')
	let lane = $derived(
		board.columns.find(
			(col) => col.lane.id === board.lastCard?.lane && col.cards.some((card) => card.id === task?.id),
		) ?? board.columns.find((col) => col.cards.some((card) => card.id === task?.id)),
	)
	let ordered = $derived(pageOrder?.cards ?? lane?.cards)
	let pos = $derived(ordered?.findIndex((card) => card.id === task?.id) ?? -1)

	let editButton = $state<HTMLButtonElement>()
	let error = $derived(board.errors.get(key))
	let copyStatus = $state('')
	function select(card?: Card) {
		if (!card || !board.index.loaded.has(card.id)) return
		board.rememberCard(card.id, lane?.lane.id)
		board.props.onselect(card.id, true)
		copyStatus = ''
		editing = null
		editingFields = undefined
	}
	async function finish() {
		editing = null
		await tick()
		editButton?.focus({ preventScroll: true })
	}
	async function copy(card: Card) {
		try {
			await navigator.clipboard.writeText(card.title ?? '')
			if (task?.id === card.id) copyStatus = t('copied')
		} catch {
			if (task?.id === card.id) copyStatus = t('copyError')
		}
	}
</script>

<Drawer title={t('details')} closeLabel={t('close')} dismiss={() => board.closeDetail()} detail>
	{#if task}
		{const current = $derived(task)}
		<div class="ba-row navigation">
			<span class="id" style:--mark={safeColor(task.hex_color)}>
				{task.identifier || '#' + (task.index || task.id)}
			</span>
			<span class="where">{lane?.lane.title}</span>
			{#if lane && ordered && pos >= 0}
				<button
					class="ba-control"
					aria-disabled={pos === 0}
					title={t('previousTask')}
					aria-label={t('previousTask')}
					onclick={() => select(ordered?.[pos - 1])}
				>
					<ChevronLeft size={18} />
				</button>
				<button
					class="ba-control"
					aria-disabled={pos === ordered.length - 1}
					title={t('nextTask')}
					aria-label={t('nextTask')}
					onclick={() => select(ordered?.[pos + 1])}
				>
					<ChevronRight size={18} />
				</button>
			{/if}
		</div>
		{#key task.id}
			{#if !board.mask && current.is_unread && board.props.selection === current.id && board.props.detail?.id === current.id && board.props.session && !board.props.session.guest}
				<TaskRead session={board.props.session} id={current.id} zh={board.props.lang === 'zh-CN'} />
			{/if}
			{#if board.owned}
				{const source = $derived(board.props.scope?.sources.get(current.project_id!))}
				<p class="path">
					{board.props.lang === 'zh-CN' ? '所属项目' : 'Source project'} · {source?.title || '—'}
					{#if !writable}
						· {t(source?.is_archived ? 'archived' : 'read')}{/if}
				</p>
			{:else if !board.mask && (board.props.project.id ?? 0) > 0 && current.project_id && current.project_id !== board.props.project.id && board.props.session && !board.props.session.guest && board.props.onlinked}
				<button class="ba-control path" onclick={() => board.props.onlinked?.(current.id)}>
					<GitBranch size={16} />{board.props.lang === 'zh-CN'
						? '前往所属项目中的任务'
						: 'Open task in its project'} · #{current.project_id}
				</button>
			{/if}
			{#if path && parent !== undefined}
				{#if board.index.loaded.has(parent)}
					<button class="ba-control path" onclick={() => select(board.index.loaded.get(parent!)?.task)}>
						<GitBranch size={16} />
						{path}
					</button>
				{:else}
					<p class="path">{path}</p>
				{/if}
			{/if}
			{#if writable && (editing === task.id || board.drafts.has(task.id))}
				<TitleEdit {board} {task} onfinish={finish} />
			{:else}
				<h3>{task.title}</h3>
			{/if}
			<div class="ba-row tools">
				{#if writable}
					{#if !task.routine?.enabled || (board.props.oncheckin && !task.routine.paused)}
						<button class="ba-control ba-solid" aria-disabled={pending} onclick={() => board.toggle(current)}>
							{#if done}<RotateCcw size={15} />{:else}<Check size={15} />{/if}
							{task.routine?.enabled ? t(done ? 'uncheck' : 'checkin') : t(done ? 'reopen' : 'done')}
						</button>
					{/if}
					{#if board.props.session}
						<button class="ba-control" disabled={pending} onclick={() => (editingFields = current.id)}>
							<Settings2 size={15} />{board.props.lang === 'zh-CN' ? '编辑任务' : 'Edit task'}
						</button>
						{#if editingFields === current.id}
							{#await import('../tasks/Properties.svelte')}
								<span role="status">{t('loading')}</span>
							{:then panel}
								<panel.default {board} task={current} close={() => (editingFields = undefined)} />
							{:catch}
								<button class="ba-control" onclick={() => (editingFields = undefined)}>{t('close')}</button>
							{/await}
						{/if}
					{/if}
					{#if editing !== task.id && !board.drafts.has(task.id)}
						<button class="ba-control" bind:this={editButton} onclick={() => (editing = current.id)}>
							<Pencil size={15} />
							{t('rename')}
						</button>
					{/if}
				{/if}
				{#if board.props.session && !board.props.session.guest && current.id > 0 && board.props.detail?.id === current.id}
					{#if tracker?.enabled()}
						<button class="ba-control" onclick={() => tracker?.open(current.id!)}>
							<Timer size={15} />{board.props.lang === 'zh-CN'
								? '工时'
								: 'Time'}{#if current.time_entries_count}
								· {current.time_entries_count}{/if}
						</button>
					{/if}
					<Subscribe
						kind="task"
						id={current.id}
						session={board.props.session}
						lang={board.props.lang}
						subscription={current.subscription}
					/>
				{/if}
				<button class="ba-control" title={t('copy')} aria-label={t('copy')} onclick={() => copy(current)}>
					<Copy size={15} />
				</button>
				{#if board.index.loaded.has(task.id)}
					<button
						class="ba-control"
						title={t('locate')}
						aria-label={t('locate')}
						onclick={() => {
							board.rememberCard(current.id, lane?.lane.id)
							board.closeDetail()
						}}
					>
						<Target size={16} />
					</button>
				{/if}
				<span role="status">{pending ? t('saving') : copyStatus}</span>
			</div>
			{#if error}<p class="ba-issue" role="alert">{t(error)}</p>{/if}
			{#if task.cover_image_attachment_id && board.props.getcover}
				<Cover {task} {board} fetchCover={board.props.getcover} />
			{/if}
			<dl>
				<dt>{t('status')}</dt>
				<dd>{t(done ? 'complete' : 'incomplete')}</dd>
				{#if due !== undefined && Number.isFinite(due)}
					<dt>{t('due')}</dt>
					<dd><time datetime={task.due_date}>{board.date.format(due)}</time></dd>
				{/if}
				{#if task.priority}<dt>{t('priority')}</dt>
					<dd>{task.priority}</dd>{/if}
				{#if task.percent_done}<dt>{t('progress')}</dt>
					<dd>{Math.round(task.percent_done * 100)}%</dd>{/if}
				{#if (!board.props.session || board.props.session.guest) && task.assignees?.length}
					<dt>{t('assignees')}</dt>
					<dd>{task.assignees.map((person) => person.name || person.username).join(' · ')}</dd>
				{/if}
				{#if (!board.props.session || board.props.session.guest) && task.labels?.length}
					<dt>{t('labels')}</dt>
					<dd>{task.labels.map((tag) => tag.title).join(' · ')}</dd>
				{/if}
			</dl>
			{#if board.props.session && !board.props.session.guest}
				<Routine session={board.props.session} {board} task={current} writable={!!writable} />
				<Assignees
					session={board.props.session}
					task={current}
					lang={board.props.lang}
					writable={!!writable}
				/>
				<TaskLabels
					session={board.props.session}
					lang={board.props.lang}
					task={current}
					writable={!!writable}
				/>
			{/if}
			{#if board.props.session}
				<Description {board} session={board.props.session} task={current} writable={!!writable} />
			{:else if current.description}
				<h4>{t('body')}</h4>
				<Document html={current.description} />
			{/if}
			<Links {board} task={current} {select} />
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
					<TaskActions
						session={board.props.session}
						task={current}
						{board}
						editing={editing === current.id || editingFields === current.id}
					/>
				{/if}
			{:else if task.attachments?.length}
				<h4>{t('attachments')} · {task.attachments.length}</h4>
				{#each task.attachments as attachment}
					<p><Paperclip size={14} /> {attachment.file?.name}</p>
				{/each}
			{/if}
		{/key}
	{:else}
		<p class="ba-issue" role="alert">{t('gone')}</p>
	{/if}
</Drawer>

<style>
	.navigation {
		margin-bottom: 12px;
	}
	.id {
		font: 700 0.9rem var(--ba-mono);
		border-inline-start: 4px solid var(--mark, var(--accent));
		padding-inline-start: 0.5rem;
	}
	.where {
		flex: 1;
		min-width: 0;
		color: var(--muted);
		font-size: 0.875rem;
	}
	h3 {
		font-size: clamp(1.25rem, 3vw, 1.65rem);
		line-height: 1.35;
		margin: 0.75rem 0 1rem;
		text-wrap: pretty;
	}
	h4 {
		border-top: 1px solid var(--line);
		padding-top: 1rem;
		font-size: 0.9rem;
	}
	.path {
		color: var(--muted);
		text-align: start;
		font-size: 0.875rem;
	}
	.tools {
		margin-bottom: 1.25rem;
	}
	.tools span {
		font-size: 0.8125rem;
	}
	dl {
		display: grid;
		grid-template-columns: auto 1fr;
		gap: 0.75rem 1.5rem;
		font-size: 0.9375rem;
		margin-block: 1.5rem;
	}
	dt {
		color: var(--muted);
	}
	dd {
		margin: 0;
	}
	.tools span:empty {
		display: none;
	}
	@media (max-width: 375px) {
		.tools .ba-control {
			padding-inline: 6px;
			min-width: 40px;
		}
	}
</style>
