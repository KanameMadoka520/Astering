<script lang="ts">
	import {
		AlarmClock,
		ArrowRightLeft,
		CalendarClock,
		Check,
		ChevronDown,
		ChevronRight,
		CircleCheck,
		CircleDashed,
		Clock,
		Crosshair,
		CornerDownRight,
		FileText,
		Flag,
		GitBranch,
		MessageSquare,
		OctagonPause,
		Paperclip,
		Pencil,
		Repeat,
		SquareCheckBig,
	} from '@lucide/svelte'
	import { tick } from 'svelte'
	import type { BoardDrag } from './drag.svelte'
	import type { Lane, Row } from './hierarchy'
	import { trail } from './hierarchy'
	import { completed, dueTime, safeColor } from './cards'
	import type { BoardModel } from './model.svelte'
	import TitleEdit from './TitleEdit.svelte'
	import Cover from './Cover.svelte'
	import Subtasks from './Subtasks.svelte'
	import { beginFields } from './Detail.svelte'

	let {
		board,
		row,
		lane,
		drag,
		focusByKey,
	}: {
		board: BoardModel
		row: Row
		lane: Lane
		drag: BoardDrag
		focusByKey: (event: KeyboardEvent) => void
	} = $props()

	let t = $derived(board.t)
	let task = $derived(row.task)
	let identifier = $derived(task.identifier || '#' + (task.index || task.id))
	let name = $derived(board.mask ? t('task') : task.title || identifier)
	let key = $derived('task:' + task.id)
	let group = $derived(lane.id + ':' + task.id)
	let folded = $derived(board.collapsed.has(group))
	let pending = $derived(board.pending.has(key))
	let writable = $derived(!row.context && board.editable(task))
	let blocked = $derived(task.related_tasks?.blocked?.some((item) => !item.done))
	let routine = $derived(task.routine?.enabled)
	let checkable = $derived(writable && (!routine || (!!board.props.oncheckin && !task.routine?.paused)))
	let done = $derived(completed(task))
	let toggleLabel = $derived(routine ? t(done ? 'uncheck' : 'checkin') : t(done ? 'reopen' : 'done'))
	let due = $derived(dueTime(task))
	let overdue = $derived(!routine && !done && due < board.now)
	let compact = $derived(board.grouped || board.display.density === 'compact')
	let ledger = $derived(board.layout === 'ledger')
	let open = $derived(!board.mask && board.props.selection === task.id)
	let sub = $derived(board.index.progress.get(task.id))
	let across = $derived(board.groupProgress?.total.get(task.id))
	let local = $derived(across ? board.groupProgress?.byLane.get(lane.id)?.get(task.id) : undefined)
	let parent = $derived(board.scope.display.get(task.id))
	let parentPath = $derived(
		board.display.showParents && !board.mask && !row.depth && parent !== undefined
			? trail(board.index, task.id, board.scope.display)
			: '',
	)
	let otherParents = $derived.by(() => {
		if (!board.display.showParents || board.mask || row.context) return []
		const parents = board.index.parents.get(task.id)
		if (!parents || parents.size < 2) return []
		const names: string[] = []
		for (const id of parents) {
			if (id === parent) continue
			const name = board.index.known.get(id)?.title?.trim()
			if (name) names.push(name)
		}
		return names
	})
	let zh = $derived(board.props.lang === 'zh-CN')
	let amount = $derived(Math.min(100, Math.max(0, Math.round((task.percent_done ?? 0) * 100))))
	let labels = $derived(board.display.showLabels ? task.labels : [])
	let people = $derived(
		board.display.showPeople
			? task.assignees
					?.map((person) => person.name || person.username)
					.filter(Boolean)
					.join(' · ')
			: '',
	)
	let error = $derived(board.errors.get(key))
	let editing = $state(false)
	const editor = Symbol()
	$effect(() => {
		if (!editing) return
		board.titleEditors.add(editor)
		return () => { board.titleEditors.delete(editor) }
	})
	let openButton = $state<HTMLButtonElement>()
	let comments = $derived(task.comment_count ?? task.comments?.length ?? 0)
	let reminders = $derived(task.reminders?.length ?? 0)
	let attachments = $derived(task.attachments?.length ?? 0)
	let priority = $derived(task.priority ?? 0)
	let description = $derived(task.description?.trim())
	let checklist = $derived.by(() => {
		if (!task.description?.includes('data-checked')) return ''
		let count = 0
		let checked = 0
		for (const match of task.description.matchAll(/<li\b[^>]*\bdata-checked=["'](true|false)["'][^>]*>/gi)) {
			count++
			if (match[1] === 'true') checked++
		}
		return count ? checked + '/' + count : ''
	})
	function openTask() {
		board.open(lane, task)
		beginFields()
	}
	function toggleTask() {
		if (!drag.suppress && checkable && !pending) void board.toggle(task)
	}
	function select(event: MouseEvent) {
		if (drag.suppress || board.mask) return
		if ((event.ctrlKey || event.metaKey) && checkable) toggleTask()
		else openTask()
	}
	function selectBody(event: MouseEvent) {
		if (
			drag.suppress || board.mask || row.context || editing || event.defaultPrevented || event.shiftKey || event.altKey
		)
			return
		if (!(event.target instanceof Element) || event.target.closest('button,a,input,select,textarea,summary,[contenteditable]'))
			return
		if (event.ctrlKey || event.metaKey) toggleTask()
		else if (document.getSelection()?.isCollapsed !== false) openTask()
	}
	function rename(event: MouseEvent) {
		if (drag.suppress) return
		if (event.detail > 0 && (event.ctrlKey || event.metaKey)) {
			if (!event.shiftKey && !event.altKey) toggleTask()
		} else startEdit()
	}
	function move() {
		if (!drag.suppress && !pending && writable && board.manual) {
			board.tool = { kind: 'move', lane: lane.id, task: task.id }
		}
	}
	async function finish() {
		editing = false
		await tick()
		openButton?.focus({ preventScroll: true })
	}
	function startEdit() {
		if (!writable || pending) return
		editing = true
	}
	function onkey(event: KeyboardEvent) {
		if (event.isComposing) return
		if (event.key === 'F2') startEdit()
		else if (event.altKey && event.key.toLowerCase() === 'm') move()
		else focusByKey(event)
	}
</script>

<!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_noninteractive_element_interactions (The task title button offers keyboard access to the same action.) -->
<article
	class={[
		'card',
		{
			ledger,
			compact,
			open,
			done: task.done,
			context: row.context,
			nested: row.depth > 0,
			picked: drag.moving?.lane.id === lane.id && drag.moving.task.id === task.id,
			marked: !board.mask && Boolean(safeColor(task.hex_color)),
		},
	]}
	style:--color={board.mask ? undefined : safeColor(task.hex_color)}
	style:--level={Math.min(row.depth, 2)}
	aria-label={name}
	aria-busy={pending}
	data-card={board.mask || row.context ? undefined : task.id}
	onclick={selectBody}
>
	{#if !row.context && !board.mask && !compact && !ledger && task.cover_image_attachment_id && board.display.showCovers && board.props.getcover}
		<Cover {board} {task} fetchCover={board.props.getcover} />
	{/if}
	{#if board.owned && !row.context}
		{const source = $derived(board.props.scope?.sources.get(task.project_id!))}
		<div class="parent source">
			<span title={source?.title}>
				{source?.title || (board.props.lang === 'zh-CN' ? '所属项目' : 'Source project')}
			</span>
			{#if !writable}<small>{t(source?.is_archived ? 'archived' : 'read')}</small>{/if}
		</div>
	{/if}
	{#if parentPath}
		<div class="parent" data-parent-hint>
			<CornerDownRight size={14} />
			{#if parent !== undefined && board.index.loaded.has(parent)}
				<button title={parentPath} onclick={() => board.jumpTo(parent!)}>{parentPath}</button>
			{:else}
				<span title={parentPath}>{parentPath}</span>
			{/if}
		</div>
	{/if}
	{#if otherParents.length}
		<div class="parent other" data-parent-hint>
			<span>{zh ? '同时也是这些任务的子任务：' : 'Also a subtask of '}<bdi>{otherParents.join(zh ? '、' : ', ')}</bdi></span>
		</div>
	{/if}
	{#if board.mask}
		<div class="redacted" aria-label={t('masked')}>
			<span></span><span></span>
		</div>
	{:else}
		<div class="face">
			{#if row.local}
				<button
					class="ba-control icon fold"
					aria-label={t(folded ? 'expand' : 'collapse') + ' ' + name}
					aria-expanded={!folded}
					onclick={() => board.toggleGroups([group], !folded)}
				>
					{#if folded}<ChevronRight class="flow-icon" size={17} />{:else}<ChevronDown size={17} />{/if}
				</button>
			{/if}
			{#if row.context}
				<strong class="ref">{t('context')}</strong>
			{:else if checkable}
				<button
					role="checkbox"
					class="ba-control icon tick"
					aria-checked={done}
					aria-disabled={pending}
					title={toggleLabel}
					aria-label={toggleLabel + ' ' + name}
					onclick={toggleTask}
				>
					<span class={{ routine }}>
						{#if done}<Check size={14} strokeWidth={3} />{/if}
					</span>
				</button>
			{:else}
				<span class="status" title={routine ? (done ? (zh ? '本期已打卡' : 'Checked in this period') : (zh ? '本期尚未打卡' : 'No check-in this period')) : t(done ? 'complete' : 'incomplete')}>
					{#if done}<CircleCheck size={16} />{:else}<CircleDashed size={16} />{/if}
				</span>
			{/if}
			{#if row.context}
				<strong class="ref-name">{name}</strong>
			{:else if editing && writable}
				<TitleEdit {board} {task} onfinish={finish} />
			{:else}
				<button
					type="button"
					class="open-task"
					data-open={task.id}
					bind:this={openButton}
					aria-current={open ? 'true' : undefined}
					onclick={select}
					onkeydown={onkey}
					onpointerdown={(event) => {
						if (event.pointerType === 'mouse') drag.arm(event, lane, task)
					}}
				>
					{#if task.is_unread}<i class="unread"></i>{/if}
					{name}
				</button>
			{/if}
			{#if writable && !editing && board.manual}
				<button
					class={['ba-control icon move', { grab: board.orderable }]}
					aria-disabled={pending}
					data-move={task.id}
					title={t(board.orderable ? 'moveHelp' : 'move') + ' · Alt+M'}
					aria-label={t('move') + ' ' + name}
					onpointerdown={(event) => drag.arm(event, lane, task)}
					onclick={move}
				>
					{#if board.orderable}<svg width="17" height="17" viewBox="0 0 17 17" aria-hidden="true">
							<path
								d="M6 4h.1 M11 4h.1 M6 8.5h.1 M11 8.5h.1 M6 13h.1 M11 13h.1"
								fill="none"
								stroke="currentColor"
								stroke-width="2.6"
								stroke-linecap="round"
							/>
						</svg>{:else}<ArrowRightLeft size={16} />{/if}
				</button>
			{/if}
		</div>
		{#if !row.context}
			<div class="metadata">
				{#if writable && !editing}
					<button
						class="code rename"
						aria-disabled={pending}
						onclick={rename}
						aria-label={t('rename') + ' ' + name}
						title={t('rename') + ' · F2'}
					>
						{identifier}<Pencil size={12} />
					</button>
				{:else}
					<span class="code">{identifier}</span>
				{/if}
				{#if priority >= board.account.minimum && !task.done}
					<span class={{ urgent: priority >= 3 }} title={t('priority') + ' ' + priority}>
						<Flag size={12} fill={priority >= 3 ? 'currentColor' : 'none'} />{priority}
					</span>
				{/if}
				{#if blocked}<span class="urgent"><OctagonPause size={13} />{t('blocked')}</span>{/if}
				{#if Number.isFinite(due)}
					<time
						class={{ urgent: overdue }}
						datetime={task.due_date}
						title={t('due') + ' ' + board.date.exact(due)}
					>
						<Clock size={13} />{overdue ? t('overdue') + ' ' : ''}{board.date.format(due)}
					</time>
				{:else if task.all_day && task.all_day_start}
					<time datetime={task.all_day_start}><CalendarClock size={13} />{task.all_day_start}</time>
				{/if}
				{#if routine}
					<span><Repeat size={13} />{task.routine?.paused ? t('paused') : t('routine')}</span>
				{:else if task.repeat_after || task.repeat_mode}
					<span title={t('repeat')}><Repeat size={13} />{t('repeat')}</span>
				{/if}
				{#if amount > 0}
					<span title={t('progress')}>
						<meter min={0} max={100} value={amount} aria-label={t('progress')}></meter>{amount}%
					</span>
				{/if}
				{#if reminders}<span title={t('reminders')}><AlarmClock size={13} />{reminders}</span>{/if}
				{#if comments}<span title={t('comments')}><MessageSquare size={13} />{comments}</span>{/if}
				{#if attachments}<span title={t('attachments')}><Paperclip size={13} />{attachments}</span>{/if}
				{#if checklist}<span title={t('checklist')}><SquareCheckBig size={13} />{checklist}</span>
				{:else if description && description !== '<p></p>' && !compact}<span title={t('body')}>
					<FileText size={13} />
				</span>{/if}
				{#if people}
					<span class="assigned" title={people}><b>{people}</b></span>
				{/if}
			</div>
		{/if}
		{#if row.local || sub || across}
			<div class="progress">
				{#if across}
					<span><GitBranch size={13} aria-hidden="true" />{t('loadedChildren')}</span>
					<span>{t('column')} {local?.done ?? 0}/{local?.total ?? 0}</span>
					<span>{t('boardScope')} {across.done}/{across.total}</span>
				{:else if board.grouped}
					<span>{t('noLoadedChildren')}</span>
				{/if}
				{#if board.focus !== task.id}
					<button
						class="ba-control"
						data-focus-target={task.id}
						onkeydown={focusByKey}
						title={t('focus')}
						onclick={() => {
							board.focusLane = lane.id
							board.focus = task.id
						}}
					>
						<Crosshair size={14} />{t('focus')}
					</button>
				{/if}
			</div>
		{/if}
		{#if !board.grouped && sub}
			<Subtasks
				{board}
				{task}
				open={(child) => {
					board.rememberCard(task.id, lane.id)
					board.props.onselect(child.id)
				}}
			/>
		{/if}
		{#if !row.context && labels?.length}
			<div class="tags">
				{#each labels as label}
					<span style:--tag={safeColor(label.hex_color)}>{label.title}</span>
				{/each}
			</div>
		{/if}
		{#if error && !row.context}
			<p class="ba-issue" role="alert">{t(error)}</p>
		{/if}
	{/if}
</article>

<style>
	.card {
		margin-inline-start: calc(var(--level) * 0.85rem);
		padding: 10px 11px 11px 13px;
		background-color: var(--surface);
		position: relative;
		border: 1px solid var(--line);
		box-shadow: 0 2px 0 color-mix(in srgb, var(--ink) 5%, transparent);
		transition:
			border-color 0.12s,
			box-shadow 0.12s;
		overflow-wrap: anywhere;
		font-size: 0.9375rem;
	}
	.card::before {
		content: '';
		position: absolute;
		left: -1px;
		top: -1px;
		height: 15px;
		width: 3px;
		background: var(--line);
	}
	.card.marked::before {
		height: calc(100% + 2px);
		background: var(--color);
	}
	.card.compact {
		padding: 5px 9px 7px;
		font-size: 0.875rem;
		box-shadow: none;
	}
	.card.nested {
		border-inline-start-style: dashed;
	}
	.card.nested::after {
		content: '';
		width: 0.475rem;
		height: 1px;
		position: absolute;
		top: 1.15rem;
		right: calc(100% + 3px);
		background: var(--muted);
	}
	.card.context {
		background: color-mix(in srgb, var(--surface) 72%, transparent);
		border-style: dashed;
	}
	.card.open,
	.card:focus-within {
		border-color: var(--blue);
	}
	.card.open {
		box-shadow: inset 3px 0 0 var(--blue);
	}
	.card.picked {
		opacity: 0.42;
	}
	.card[aria-busy='true'] {
		border-style: dotted;
	}
	.parent {
		padding: 0 0 4px;
		display: flex;
		color: var(--muted);
		align-items: center;
		gap: 5px;
		font-size: 0.8125rem;
	}
	.parent span,
	.parent button,
	.assigned b {
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		font-weight: 550;
	}
	.parent.source {
		grid-column: 1/-1;
		color: var(--blue);
	}
	.source small {
		color: var(--muted);
		white-space: nowrap;
	}
	.parent button:hover {
		text-decoration: underline;
	}
	.parent.other span {
		min-width: 0;
		white-space: normal;
		overflow-wrap: anywhere;
	}
	.face {
		display: flex;
		align-items: flex-start;
		gap: 0.15rem;
	}
	.status {
		margin: 4px 5px 0 0;
		display: flex;
	}
	.face .icon {
		min-width: 26px;
		min-height: 28px;
		padding: 0;
		margin-block: -2px;
		color: var(--muted);
	}
	.face .icon.tick,
	.face .fold {
		margin-inline-start: -4px;
	}
	.face .tick span {
		display: grid;
		place-items: center;
		width: 16px;
		height: 16px;
		border: 1.5px solid var(--muted);
		border-radius: 2px;
	}
	.face .tick span.routine {
		border-radius: 50%;
	}
	.face .tick[aria-checked='true'] span {
		background: var(--ink);
		border-color: var(--ink);
		color: var(--surface);
	}
	.face .open-task,
	.ref-name {
		text-align: start;
		min-width: 0;
		flex: 1;
		font-size: inherit;
		font-weight: 690;
		line-height: 1.5;
		min-height: 24px;
		text-wrap: pretty;
		white-space: pre-wrap;
		overflow-wrap: anywhere;
	}
	.unread {
		display: inline-block;
		margin-right: 5px;
		width: 7px;
		height: 7px;
		border-radius: 50%;
		background: var(--blue);
	}
	.ref {
		border: 1px dashed var(--muted);
		font-size: 0.75rem;
		padding: 1px 5px;
	}
	.face .open-task:hover {
		color: var(--blue);
	}
	.done .open-task {
		text-decoration: line-through;
		color: var(--muted);
	}
	.face .icon.move {
		margin-inline-end: -7px;
	}
	.grab {
		cursor: grab;
		touch-action: none;
	}
	.metadata,
	.progress,
	.tags {
		display: flex;
		align-items: center;
		gap: 5px 10px;
		flex-wrap: wrap;
		font: 500 0.75rem/1.5 var(--ba-font);
		color: var(--muted);
		margin-top: 7px;
	}
	.metadata > *,
	.progress > span {
		display: inline-flex;
		gap: 4px;
		align-items: center;
		min-width: 0;
	}
	.metadata .code {
		display: inline-flex;
		font-family: var(--ba-mono);
		line-height: 1.45;
		font-size: 0.75rem;
		letter-spacing: -0.035em;
		background-color: color-mix(in srgb, var(--ink) 5%, var(--surface));
		padding-inline: 5px;
		border-inline-start: 2px solid var(--line);
	}
	.metadata .rename:is(:hover, :focus-visible) {
		color: var(--blue);
	}
	.metadata .rename :global(svg) {
		display: none;
	}
	.metadata .urgent {
		color: var(--ba-danger);
		font-weight: 660;
	}
	.assigned {
		margin-inline-start: auto;
		max-width: 48%;
	}
	.assigned::before {
		content: '';
		width: 6px;
		height: 6px;
		background: var(--blue);
		border-radius: 50%;
		flex: none;
	}
	meter {
		appearance: none;
		height: 5px;
		width: 3.25rem;
		background: var(--line);
		border: none;
	}
	meter::-webkit-meter-bar {
		background: var(--line);
		border: none;
		border-radius: 0;
	}
	meter::-webkit-meter-optimum-value {
		background: repeating-linear-gradient(-60deg, var(--blue) 0 4px, transparent 4px 5px);
	}
	meter::-moz-meter-bar {
		background: var(--blue);
	}
	.progress {
		border-top: 1px solid var(--line);
		padding-top: 5px;
	}
	.progress button {
		font-size: 0.75rem;
		min-height: 25px;
		padding: 3px;
		margin-inline-start: auto;
	}
	.tags {
		gap: 4px;
	}
	.tags span {
		border-inline-start: 3px solid var(--tag, var(--line));
		padding: 1px 7px;
		color: var(--ink);
		background: color-mix(in srgb, var(--tag, var(--ink)) 10%, var(--surface));
	}
	.compact .metadata,
	.compact .progress,
	.compact .tags {
		margin-top: 4px;
	}
	.redacted {
		padding: 2px 1px;
	}
	.redacted span {
		display: block;
		width: 86%;
		height: 12px;
		margin-block: 4px;
		background: repeating-linear-gradient(-55deg, var(--line) 0 2px, transparent 2px 4px);
	}
	.redacted span + span {
		width: 45%;
		height: 8px;
	}
	@media (hover: hover) and (pointer: fine) {
		.metadata .rename {
			position: relative;
		}
		.metadata .rename :global(svg) {
			display: block;
			position: absolute;
			right: 2px;
			transform: translateX(100%);
			background-color: var(--surface);
			opacity: 0;
			pointer-events: none;
		}
		.metadata .rename:is(:hover, :focus-visible) :global(svg) {
			opacity: 1;
		}
		.card:hover {
			border-color: var(--muted);
		}
		.card:not(.picked):hover {
			box-shadow: 0 3px 0 color-mix(in srgb, var(--ink) 12%, transparent);
		}
	}
	@media (pointer: coarse), (max-width: 640px) {
		.face .icon {
			min-width: 44px;
			min-height: 44px;
			margin: 0;
		}
		.metadata .rename {
			min-height: 44px;
			margin-block: -10px;
			background: transparent;
			border-inline-start: none;
			padding: 0;
		}
		.face .open-task {
			min-height: 44px;
		}
		.face .tick span {
			width: 19px;
			height: 19px;
		}
		.face .icon.tick {
			margin-inline-start: -9px;
		}
		.face .icon.fold {
			margin-inline-start: -5px;
		}
		.parent button,
		.progress button {
			min-height: 44px;
		}
	}
	@container surface (min-width: 830px) {
		.ledger {
			display: grid;
			align-items: center;
			grid-template-columns: minmax(0, 1fr) minmax(32%, 38%);
			gap: 6px 20px;
		}
		.ledger .face {
			grid-column: 1;
		}
		.ledger .metadata {
			grid-column: 2;
			grid-row: 1 / span 2;
			margin: 0;
		}
		.ledger .progress,
		.ledger .tags {
			grid-column: 1 / -1;
			margin: 0;
		}
	}
</style>
