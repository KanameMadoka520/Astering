<script lang="ts">
	import { ArrowUp, ArrowDown, ChevronsUpDown, GitBranch, ChevronLeft, ChevronRight } from '@lucide/svelte'
	import type { BoardModel } from '../board/model.svelte'
	import { trail, type Card } from '../board/hierarchy'
	import { dueTime, completed, safeColor } from '../board/cards'
	import { ordered, fieldFor, columnKeys, type Params, type Column, type Field } from './filters'
	import { localize } from '../i18n/messages.svelte'
	import { columnLabel } from './labels'
	import { epoch, isDay, lastAllDayDate } from './schedule'
	import { followLink } from './links'
	import { priorities } from '../tasks/properties'
	import State from './State.svelte'
	import Subtasks from '../board/Subtasks.svelte'
	let {
		board,
		tasks,
		visible,
		params,
		combineColumns,
		onsort,
	}: {
		board: BoardModel
		tasks: Card[]
		visible: Column[]
		params: Params
		combineColumns: boolean
		onsort: (field: Field, append: boolean) => void
	} = $props()
	let sorted = $derived(ordered(params))
	let active = $derived(columnKeys.filter((k) => visible.includes(k)))
	let zh = $derived(board.props.lang === 'zh-CN')
	let priorityNames = $derived(priorities(zh))
	let root = $state<HTMLElement>()
	let left = $state(0),
		inner = $state(0),
		outer = $state(0)
	// Showing the pan strip also changes the scroll area's height. Measure
	// both widths together outside observer delivery, and keep the last
	// visible measurements while the screenshot dialog hides the table.
	function observeWidths(table: HTMLTableElement) {
		const container = table.parentElement!
		let frame = 0
		const observer = new ResizeObserver(() => {
			if (frame) return
			frame = requestAnimationFrame(() => {
				frame = 0
				const width = container.clientWidth
				if (!width) return
				outer = width
				inner = table.offsetWidth
				left = container.scrollLeft
			})
		})
		observer.observe(container)
		observer.observe(table)
		return () => {
			cancelAnimationFrame(frame)
			observer.disconnect()
		}
	}
	let dateKeys = ['created', 'updated', 'doneAt', 'startDate', 'endDate', 'dueDate']
	let direct = $derived(active.includes('title') || active.includes('index'))
	let offset = $derived(active.includes('title') ? 'title' : active[0])
	let account = $derived(board.props.session && !board.props.session.guest)
	function civilDate(task: Card, column: Column) {
		if (column === 'startDate' && task.all_day_start && isDay(task.all_day_start)) return task.all_day_start
		if (column === 'endDate') return lastAllDayDate(task.all_day_end)
	}
	function open(task: Card) {
		if (!board.mask) {
			board.lastCard = { task: task.id, lane: board.props.view.id! }
			board.props.onselect(task.id)
		}
	}
	function pan(direction: number) {
		root?.scrollBy({
			left: direction * outer * 0.7,
			behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth',
		})
	}
	function monitor() {
		left = root?.scrollLeft ?? 0
	}
	$effect(() => {
		params.page
		if (root) root.scrollTop = 0
	})
</script>

{#snippet taskOpening(task: Card, field: 'title' | 'index', focus: boolean)}
	{#snippet label()}
		{#if field === 'title'}
			{const path = $derived(trail(board.index, task.id))}
			{#if path}<small><GitBranch size={13} /> {path}</small>{/if}
			<b>{task.title}</b>
		{:else}{task.identifier || '#' + task.index}{/if}
	{/snippet}
	{#if account}
		<a
			class={field}
			href={'/tasks/' + task.id}
			target="_blank"
			rel="noopener"
			data-open={focus ? task.id : undefined}
			onclick={(event) => followLink(event, () => open(task))}
		>
			{@render label()}
		</a>
	{:else}
		<button class={field} data-open={focus ? task.id : undefined} onclick={() => open(task)}>
			{@render label()}
		</button>
	{/if}
{/snippet}

<div class="table-wrap">
	<!-- svelte-ignore a11y_no_noninteractive_tabindex (keyboard users need a focus target for native scrolling) -->
	<div
		class="scroll"
		data-mask-scroll
		data-voice-scroll={board.mask ? undefined : 'table'}
		role="region"
		aria-label={zh ? '可滚动表格区域' : 'Scrollable task table'}
		tabindex="0"
		bind:this={root}
		onscroll={monitor}
	>
		<table
			{@attach observeWidths}
			aria-label={localize('project.table.title', zh ? '任务表格' : 'Task table')}
		>
			<thead>
				<tr>
					{#each active as column (column)}
						{const field = $derived(fieldFor(column))}
						{const rank = $derived(sorted.findIndex((s) => s.field === field))}
						<th
							scope="col"
							class={{ fixed: offset === column }}
							aria-sort={field && params.field === field
								? params.order === 'asc'
									? 'ascending'
									: 'descending'
								: undefined}
						>
							{#if field}
								<button
									onclick={(e) => onsort(field, e.ctrlKey || e.metaKey)}
									disabled={board.mask}
									title={combineColumns
										? zh
											? '调整组合排序'
											: 'Change combined sorting'
										: zh
											? '按住 Ctrl 或 ⌘ 组合排序'
											: 'Hold Ctrl or ⌘ to sort by multiple columns'}
								>
									{columnLabel(column, board.props.lang)}
									{#if rank >= 0}
										{#if sorted.length > 1}<small>{rank + 1}</small>{/if}
										{#if sorted[rank].order === 'asc'}<ArrowUp size={14} />{:else}<ArrowDown size={14} />{/if}
									{:else}<ChevronsUpDown size={14} />{/if}
								</button>
							{:else}<span>{columnLabel(column, board.props.lang)}</span>{/if}
						</th>
					{/each}
				</tr>
			</thead>
			<tbody>
				{#each tasks as task (task.id)}
					{const key = $derived('task:' + task.id)}
					{const late = $derived(!completed(task) && dueTime(task) < board.now)}
					<tr class={{ done: completed(task) }} data-row={board.mask ? undefined : task.id}>
						{#each active as column (column)}
							<td
								class={{
									fixed: offset === column,
									late: column === 'dueDate' && late,
									date: dateKeys.includes(column),
								}}
							>
								{#if !board.mask && !direct && column === offset}
									{@render taskOpening(task, 'index', true)}
								{/if}
								{#if board.mask}<span class="mask">••••</span>
								{:else if column === 'title' || column === 'index'}
									{@render taskOpening(task, column, column === offset)}
									{#if column === 'title' && board.index.progress.has(task.id)}
										<Subtasks
											{board}
											{task}
											open={(child) => {
												board.lastCard = { task: task.id, lane: board.props.view.id! }
												board.props.onselect(child.id)
											}}
										/>
									{/if}
								{:else if column === 'done'}<State {board} {task} />
								{:else if column === 'project'}
									{const source = $derived(
										task.project_id === board.props.project.id
											? board.props.project
											: board.props.scope?.sources.get(task.project_id!),
									)}
									{#if source?.id && source.id > 0 && source.title && board.props.onproject}
										<a
											class="source"
											href={'/projects/' + source.id}
											onclick={(event) => followLink(event, () => board.props.onproject?.(source.id!))}
										>
											{source.title}
										</a>
									{:else}{source?.title || '—'}{/if}
								{:else if column === 'assignees'}{task.assignees
										?.map((u) => u.name || u.username)
										.join(' · ') || '—'}
								{:else if column === 'labels'}
									{#each task.labels ?? [] as tag}
										<span class="label" style:--swatch={safeColor(tag.hex_color)}>{tag.title}</span>
									{:else}—{/each}
								{:else if column === 'priority'}{priorityNames[task.priority ?? 0] ?? '—'}
								{:else if column === 'createdBy'}{task.created_by?.name || task.created_by?.username || '—'}
								{:else if column === 'commentCount'}{task.comment_count ?? '—'}
								{:else if column === 'percentDone'}
									{const progress = $derived(Math.round(100 * (task.percent_done ?? 0)))}
									<progress value={progress} max="100" aria-label={board.t('progress')}></progress>
									{progress}%
								{:else if task.all_day && (column === 'startDate' || column === 'endDate')}
									{const civil = $derived(civilDate(task, column))}
									{#if civil}<time datetime={civil}>{civil}</time>{:else}—{/if}
								{:else}
									{const value = $derived(
										task[
											fieldFor(column)! as
												'due_date' | 'start_date' | 'end_date' | 'created' | 'updated' | 'done_at'
										],
									)}
									{const stamp = $derived(epoch(value))}
									{#if stamp !== undefined}
										<time datetime={value} title={board.date.exact(stamp)}>
											{board.date.timestamp(stamp, board.now)}
										</time>
									{:else}—{/if}
								{/if}
							</td>
						{/each}
					</tr>
					{#if !board.mask && board.errors.has(key)}
						<tr>
							<td class="ba-issue" colspan={active.length}>
								<span role="alert">{board.t(board.errors.get(key)!)}</span>
							</td>
						</tr>
					{/if}
				{/each}
			</tbody>
		</table>
	</div>
	{#if inner > outer + 2}
		<div class="pan">
			<button
				class="ba-control ba-icon"
				disabled={left <= 1}
				aria-label={zh ? '向左滚动' : 'Scroll left'}
				onclick={() => pan(-1)}
			>
				<ChevronLeft size={17} />
			</button>
			<div><i style:width={(outer / inner) * 100 + '%'} style:left={(left / inner) * 100 + '%'}></i></div>
			<button
				class="ba-control ba-icon"
				disabled={left + outer >= inner - 1}
				aria-label={zh ? '向右滚动' : 'Scroll right'}
				onclick={() => pan(1)}
			>
				<ChevronRight size={17} />
			</button>
		</div>
	{/if}
</div>

<style>
	.table-wrap {
		flex: 1;
		display: flex;
		flex-direction: column;
		min-width: 0;
		min-height: 0;
	}
	.scroll {
		overflow: auto;
		overscroll-behavior: contain;
		flex: 1;
	}
	table {
		width: 100%;
		border-spacing: 0;
		border-collapse: separate;
		background: var(--surface);
		text-align: left;
		font-size: 0.875rem;
		line-height: 1.55;
	}
	thead {
		position: sticky;
		top: 0;
		z-index: 3;
	}
	th,
	td {
		border-inline-end: 1px solid var(--line);
		border-bottom: 1px solid var(--line);
		padding: 5px 12px;
		max-width: 350px;
		overflow-wrap: anywhere;
	}
	th {
		color: var(--surface);
		background: var(--ink);
		white-space: nowrap;
		font-weight: 625;
	}
	th[aria-sort] {
		box-shadow: inset 0 -3px 0 var(--accent);
	}
	th button,
	th span {
		min-height: 34px;
		display: inline-flex;
		align-items: center;
		gap: 6px;
		white-space: nowrap;
	}
	.date {
		font: 500 0.825rem var(--mono);
		white-space: nowrap;
	}
	tr {
		background: var(--surface);
	}
	tr:nth-child(even) {
		background: color-mix(in srgb, var(--paper) 60%, var(--surface));
	}
	tr:hover,
	tr:focus-within {
		background: color-mix(in srgb, var(--blue) 8%, var(--surface));
	}
	td {
		background: inherit;
	}
	.title {
		text-align: start;
		width: 100%;
		min-width: clamp(210px, 30cqi, 320px);
		min-height: 44px;
		padding-block: 4px;
		overflow-wrap: anywhere;
	}
	a.title {
		display: flex;
		flex-direction: column;
		justify-content: center;
	}
	.fixed {
		position: sticky;
		left: 0;
		z-index: 1;
	}
	.title small {
		display: block;
		color: var(--muted);
		font-size: 0.77rem;
		line-height: 1.5;
	}
	.done b {
		color: var(--muted);
		text-decoration: line-through;
	}
	.title:hover b,
	.index:hover,
	.source:hover {
		color: var(--blue);
		text-decoration: underline;
	}
	.index {
		font: 620 0.875rem var(--mono);
		color: var(--blue);
		white-space: nowrap;
		min-height: 42px;
	}
	a.index {
		display: inline-flex;
		align-items: center;
	}
	.source {
		color: var(--blue);
	}
	.late {
		color: var(--error);
	}
	.label {
		display: inline-block;
		border-inline-start: 3px solid var(--swatch, var(--muted));
		margin: 3px;
		padding: 1px 5px;
	}
	progress {
		width: 52px;
		accent-color: var(--blue);
	}
	.pan {
		display: flex;
		align-items: center;
		gap: 8px;
		border-top: 1px solid var(--line);
		background: var(--surface);
	}
	.pan div {
		flex: 1;
		position: relative;
		background: var(--dim);
		height: 3px;
	}
	.pan i {
		position: absolute;
		background: var(--ink);
		height: 3px;
	}
	.pan button:disabled {
		opacity: 0.42;
	}
	@container board (max-width:760px) {
		.fixed {
			position: static;
		}
		th,
		td {
			padding: 4px 8px;
		}
		th button {
			min-height: 44px;
		}
	}
	@media (pointer: coarse) {
		.pan button {
			min-width: 44px;
			min-height: 44px;
		}
	}
</style>
