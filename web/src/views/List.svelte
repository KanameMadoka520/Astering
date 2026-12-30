<script lang="ts">
	import { localize } from '../i18n/messages.svelte'
	import { onMount, tick } from 'svelte'
	import { createQuery } from '@tanstack/svelte-query'
	import { projectIndex } from '../core/projects'
	import {
		ArrowDown,
		ArrowUp,
		ChevronsDown,
		ChevronsUp,
		ChevronRight,
		ChevronDown,
		GitBranch,
		GripVertical,
		MessageSquare,
		CalendarDays,
		Paperclip,
		UserRound,
		Flag,
		Star,
	} from '@lucide/svelte'
	import { projectViewTasksList, tasksPositionUpdate } from '@sdk/sdk.gen'
	import { visibleRange } from './window.svelte'
	import { localParents, projectLabel } from './tree'
	import { groupRows, plainRow, hasId, trail, type Card } from '../board/hierarchy'
	import { dueTime, completed, safeColor } from '../board/cards'
	import { clearProject, dropProject, highlightProject } from '../board/projectDrop'
	import type { BoardModel } from '../board/model.svelte'
	import type { Session } from '../core/session'
	import { taskParams, type Params } from './filters'
	import { between, listOrder } from './order'
	import Drawer from '../board/Drawer.svelte'
	import State from './State.svelte'
	import ParentLinks from './ParentLinks.svelte'
	import TitleEdit from '../board/TitleEdit.svelte'
	let {
		board,
		tasks,
		params,
		session,
		grouped,
		pages,
		onEdit,
	}: {
		board: BoardModel
		tasks: Card[]
		params: Params
		session: Session
		grouped: boolean
		pages: number
		onEdit: (busy: boolean) => void
	} = $props()
	const listId = $props.id()
	let t = $derived(board.t)
	let zh = $derived(board.props.lang === 'zh-CN')
	let pid = $derived(board.props.project.id!)
	let vid = $derived(board.props.view.id!)
	const projects = createQuery(() => ({
		...projectIndex(session),
		enabled: !session.guest && pid > 0 && tasks.some((task) => task.project_id !== pid),
	}))
	let sources = $derived(
		new Map(projects.data?.flatMap((project) => (project.id ? [[project.id, project] as const] : []))),
	)
	let folded = $derived(new Set(board.display.collapsed))
	let display = $derived(grouped ? localParents(tasks, board.index) : board.index.display)
	let rows = $derived(
		grouped ? groupRows(tasks, board.index, display, folded, vid).rows : tasks.map(plainRow),
	)
	let scroll = $state<HTMLElement>()
	const range = visibleRange(
		() => scroll,
		() => rows,
		() => 82,
	)
	export function orderedTasks() {
		return { cards: rows.map((row) => row.task), display }
	}
	export async function focusTask(id: number) {
		const index = rows.findIndex((row) => row.task.id === id)
		if (index >= 0) await range.focus(index)
	}

	let moving = $state<Card>()
	let editing = $state<number>()
	let orderable = $derived(
		board.write && !grouped && !params.q && !params.expression && params.field === 'position',
	)
	let busy = $derived(board.pending.has('position'))
	$effect(() => onEdit(moving !== undefined || editing !== undefined || busy))
	let error = $derived(board.errors.get('position'))
	let grip = $state<{ index: number; target: number; top: number; left: number; width: number; y: number }>()
	let start:
		| {
				button: HTMLButtonElement
				index: number
				pointer: number
				y: number
				x: number
				items: Card[]
				title?: Card
		  }
		| undefined
	let mouseY = 0
	let animation = 0
	let suppress = false
	let traveling = false
	let suppressTimer: ReturnType<typeof setTimeout>

	function toggle(id: number) {
		const key = vid + ':' + id
		const next = new Set(folded)
		if (next.has(key)) next.delete(key)
		else next.add(key)
		board.change({ collapsed: [...next] })
	}
	async function move(task: Card, to: number) {
		const index = tasks.findIndex((t) => t.id === task.id)
		if (
			!orderable ||
			!board.editable(task) ||
			busy ||
			to === index ||
			index < 0 ||
			to < 0 ||
			to >= tasks.length
		)
			return
		const path = { project: pid, view: vid }
		const query = taskParams('list', params, board.props.timezone || 'GMT')
		const original = tasks
		const page = async (p: number) => {
			const { data } = await projectViewTasksList({
				client: session.client,
				path,
				signal: session.signal,
				query: { ...query, page: p },
			})
			return (data.items ?? []).filter(hasId)
		}
		const saved = await board.run(
			'position',
			async () => {
				const before = to === 0 && params.page > 1 ? (await page(params.page - 1)).at(-1) : undefined
				const after =
					to === original.length - 1 && params.page < pages ? (await page(params.page + 1))[0] : undefined
				const position = between(task, original, to, before, after)
				if (
					tasks !== original ||
					!position ||
					board.closed ||
					!orderable ||
					(to === 0 && params.page > 1 && !before) ||
					(to === original.length - 1 && params.page < pages && !after)
				)
					throw { status: 409 }
				const plan = listOrder(pid, query, original, task.id, to, before, after)
				const refresh = () =>
					session.cache.invalidateQueries({ queryKey: ['views', path.project, path.view] })
				try {
					const { data } = await tasksPositionUpdate({
						client: session.client,
						path: { task: task.id },
						headers: plan.headers,
						body: { project_view_id: path.view, position },
					})
					if (
						data.task_id !== task.id ||
						data.project_view_id !== path.view ||
						!Number.isFinite(data.position)
					)
						throw new TypeError('Unverified list position')
				} catch (reason) {
					// Refresh on conflict or a lost response. Never replay a drag.
					if (
						!session.signal.aborted &&
						((reason as { status?: number })?.status === 409 || reason instanceof TypeError)
					)
						await refresh()
					throw reason
				}
				session.check()
				await refresh()
				await tick()
				if (!board.closed && !plan.matches(tasks)) throw { status: 409 }
			},
			'moved',
		)
		if (saved) {
			moving = undefined
			await tick()
			scroll?.querySelector<HTMLButtonElement>('[data-open="' + task.id + '"]')?.focus()
		}
	}
	function begin(e: PointerEvent, index: number, title?: Card) {
		if (e.button !== 0 || !e.isPrimary || busy || (!orderable && !title) || start) return
		if (
			title &&
			(e.pointerType !== 'mouse' ||
				!board.editable(title) ||
				!document.querySelector('#rail.expanded [data-project-drop]'))
		)
			return
		const button = e.currentTarget as HTMLButtonElement
		button.setPointerCapture(e.pointerId)
		start = { button, index, pointer: e.pointerId, x: e.clientX, y: e.clientY, items: tasks, title }
		suppress = false
		clearTimeout(suppressTimer)
	}
	function frame() {
		animation = 0
		if (!start || !scroll || start.items !== tasks || !orderable) {
			cancel()
			return
		}
		const viewport = scroll.getBoundingClientRect()
		const speed = Math.min(
			20,
			Math.max(
				-20,
				mouseY < viewport.top + 42
					? (mouseY - viewport.top - 42) / 2
					: mouseY > viewport.bottom - 42
						? (mouseY - viewport.bottom + 42) / 2
						: 0,
			),
		)
		const previous = scroll.scrollTop
		if (speed) scroll.scrollTop += speed
		const cards = scroll.querySelectorAll<HTMLElement>('ol > [data-row]')
		// Manual ordering uses a flat page; row midpoints increase in DOM order.
		let low = 0,
			high = cards.length
		while (low < high) {
			const middle = (low + high) >>> 1
			const rect = cards[middle].getBoundingClientRect()
			if (mouseY < rect.top + rect.height / 2) high = middle
			else low = middle + 1
		}
		const offset = low
		const target = offset > start.index ? offset - 1 : offset
		const b = cards[Math.min(offset, cards.length - 1)]?.getBoundingClientRect()
		if (!b) {
			cancel()
			return
		}
		grip = {
			index: start.index,
			target,
			top: offset === cards.length ? b.bottom : b.top,
			left: b.left,
			width: b.width,
			y: mouseY,
		}
		if (speed && scroll.scrollTop !== previous) animation = requestAnimationFrame(frame)
	}
	function drag(e: PointerEvent) {
		if (!start || start.pointer !== e.pointerId) return
		if (!grip && !traveling && Math.hypot(e.clientX - start.x, e.clientY - start.y) < 5) return
		traveling = true
		highlightProject(board, start.title ?? start.items[start.index], e.clientX, e.clientY)
		if (start.title) return
		mouseY = e.clientY
		if (!animation) animation = requestAnimationFrame(frame)
	}
	function cancel() {
		clearProject(board)
		if (animation) cancelAnimationFrame(animation)
		animation = 0
		const old = start
		start = undefined
		if (old?.button.hasPointerCapture(old.pointer)) old.button.releasePointerCapture(old.pointer)
		if (grip || traveling) {
			suppress = true
			suppressTimer = setTimeout(() => (suppress = false), 300)
		}
		traveling = false
		grip = undefined
	}
	function finish(e: PointerEvent) {
		if (!start || start.pointer !== e.pointerId) return
		const rail = traveling && start.items === tasks && (start.title ?? start.items[start.index])
		if (rail && (start.title || document.elementFromPoint(e.clientX, e.clientY)?.closest('#rail'))) {
			cancel()
			dropProject(board, rail, e.clientX, e.clientY)
			return
		}
		if (animation) {
			cancelAnimationFrame(animation)
			mouseY = e.clientY
			frame()
		}
		const last = grip
		const row = last && start && start.items === tasks ? tasks[last.index] : undefined
		const box = scroll?.getBoundingClientRect()
		cancel()
		if (
			row &&
			box &&
			last &&
			e.clientX >= box.left &&
			e.clientX <= box.right &&
			e.clientY >= box.top &&
			e.clientY <= box.bottom
		)
			move(row, last.target)
	}
	function keys(e: KeyboardEvent) {
		if (e.key === 'Escape' && start) {
			e.preventDefault()
			cancel()
			return
		}
		if (
			board.mask ||
			e.defaultPrevented ||
			e.metaKey ||
			e.ctrlKey ||
			e.altKey ||
			e.isComposing ||
			document.querySelector('dialog[open]')
		)
			return
		if ((e.target as HTMLElement)?.closest('select,input,textarea,[contenteditable]') || !scroll) return
		const slot = (document.activeElement as HTMLElement)?.closest<HTMLElement>('[data-index]')
		const current = slot && scroll.contains(slot) ? Number(slot.dataset.index) : -1
		const action =
			e.code === 'KeyJ'
				? 'ArrowDown'
				: e.code === 'KeyK'
					? 'ArrowUp'
					: current >= 0 && (e.target as HTMLElement)?.matches('[data-open]')
						? e.key
						: ''
		if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(action)) return
		e.preventDefault()
		const next =
			action === 'Home'
				? 0
				: action === 'End'
					? rows.length - 1
					: action === 'ArrowDown'
						? current + 1
						: current === -1
							? rows.length - 1
							: current - 1
		void range.focus(Math.max(0, Math.min(rows.length - 1, next)))
	}
	$effect(() => {
		params.page
		if (scroll) scroll.scrollTop = 0
	})
	onMount(() => {
		window.addEventListener('keydown', keys)
		window.addEventListener('blur', cancel)
		return () => {
			window.removeEventListener('keydown', keys)
			window.removeEventListener('blur', cancel)
			cancel()
			clearTimeout(suppressTimer)
		}
	})
</script>

{#snippet orderError()}
	{#if error}
		<div class="ba-issue order-error" role="alert">
			{error === 'stale'
				? zh
					? '任务顺序已变化。请核对列表，重新选择位置。'
					: 'The order changed. Review the list and choose a position again.'
				: t(error)}
		</div>
	{/if}
{/snippet}
{#if !moving && !board.mask}{@render orderError()}{/if}
<div class="list" bind:this={scroll}>
	<ol style:padding-block-start={range.before + 'px'} style:padding-block-end={range.after + 'px'}>
		{#each range.items as row, relative (row.key)}
			{const i = $derived(range.first + relative)}
			{const task = $derived(row.task)}
			{const description = $derived(listId + '-' + row.key)}
			{const due = $derived(dueTime(task))}
			{const key = $derived('task:' + task.id)}
			{const progress = $derived(board.index.progress.get(task.id))}
			{const path = $derived(trail(board.index, task.id))}
			{const locked = $derived(board.mask || row.context || !board.editable(task))}
			{const editingTitle = $derived(!locked && (editing === task.id || board.drafts.has(task.id)))}
			{const favorite = $derived(!locked && !session.guest)}
			<li
				class={{ done: completed(task), context: row.context, lifted: grip?.index === i }}
				data-row={board.mask ? undefined : task.id}
				data-index={i}
				aria-posinset={i + 1}
				aria-setsize={rows.length}
				{@attach range.measure}
				style:--depth={Math.min(row.depth, 4)}
				style:--mark={safeColor(task.hex_color)}
			>
				{#if !row.context && !board.mask}<State {board} {task} {description} />{:else}<span class="space"
					></span>{/if}
				<div class="entry">
					{#if board.mask}<span>{t('task')} · {i + 1}</span>
					{:else}
						<div class="top">
							<span class="id">{task.identifier || '#' + task.index}</span>
							{#if row.context}<small>{t('context')}</small>{/if}
							{#if path.includes(' › ') && (!grouped || !row.depth)}<small>
									<GitBranch size={13} />
									{path}
								</small>{/if}
							{#if board.index.parents.has(task.id)}<ParentLinks {board} {task} />{/if}
							{#if pid < 0}<small class="origin">
									{projectLabel(task, board.props.project, board.props.scope?.sources)}
								</small>
							{:else if pid > 0 && task.project_id && task.project_id !== pid}
								{#if board.props.onlinked && !session.guest}<button
										class="source"
										onclick={() => board.props.onlinked?.(task.id)}
										title={zh ? '前往所属项目中的任务' : 'Open task in its project'}
									>
										{projectLabel(task, board.props.project, sources)} ↗
									</button>
								{:else}<small>{zh ? '关联项目' : 'Other project'} #{task.project_id}</small>{/if}
							{/if}
							{#if task.is_unread}<i title={localize('notification.unread', zh ? '未读' : 'Unread')}></i>{/if}
						</div>
						{#if editingTitle}
							<TitleEdit {board} {task} onfinish={() => (editing = undefined)} />
							<span id={description} hidden>{task.title}</span>
						{:else}
							<div class="subject">
								{#if row.local}
									{const closed = $derived(folded.has(vid + ':' + task.id))}
									<button
										class="ba-control ba-icon"
										onclick={() => toggle(task.id)}
										aria-expanded={!closed}
										aria-label={t(closed ? 'expand' : 'collapse') + ' ' + task.title}
									>
										{#if closed}<ChevronRight size={16} />{:else}<ChevronDown size={16} />{/if}
									</button>
								{/if}
								{#if row.context}<span>{task.title}</span>
								{:else}
									<button
										id={description}
										class="name"
										data-open={task.id}
										onpointerdown={(e) => {
											if (!locked) begin(e, i, task)
										}}
										onpointermove={drag}
										onlostpointercapture={cancel}
										onpointercancel={cancel}
										onpointerup={finish}
										onclick={(e) => {
											if (!suppress || !e.detail) board.open(board.lanes[0], task)
										}}
										onkeydown={(e) => {
											if (!locked && e.key === 'F2') {
												e.preventDefault()
												editing = task.id
											}
										}}
									>
										{task.title}
									</button>
								{/if}
							</div>
						{/if}
						{#if !row.context}
							<div class="meta">
								{#if (task.priority ?? 0) >= board.account.minimum && !completed(task)}<span>
										<Flag size={14} />
										{t('priority')}
										{task.priority}
									</span>{/if}
								{#if progress}<span><GitBranch size={13} /> {progress.done} / {progress.total}</span>{/if}
								{#if task.percent_done}<span>
										<progress max="1" value={task.percent_done} aria-label={t('progress')}></progress>
										{Math.round(task.percent_done * 100)}%
									</span>{/if}
								{#if task.comment_count}<span><MessageSquare size={13} /> {task.comment_count}</span>{/if}
								{#if task.attachments?.length}<span>
										<Paperclip size={13} />
										{task.attachments.length}
									</span>{/if}
								{#if task.assignees?.length}<span>
										<UserRound size={13} />
										{task.assignees.map((u) => u.name || u.username).join(' · ')}
									</span>{/if}
								{#each task.labels ?? [] as tag}<span class="tag" style:--label={safeColor(tag.hex_color)}>
										{tag.title}
									</span>{/each}
							</div>
						{/if}
						{#if board.errors.has(key)}<div class="ba-issue" role="alert">
								{t(board.errors.get(key)!)}
							</div>{/if}
					{/if}
				</div>
				{#if Number.isFinite(due) && !board.mask && !row.context}
					<time
						datetime={task.due_date}
						title={t('due') + ' ' + board.date.exact(due)}
						class={{ late: due < board.now && !completed(task) }}
					>
						<CalendarDays size={14} />
						{board.date.format(due)}
					</time>
				{/if}
				{#if favorite || (orderable && !locked)}
					<div class="row-actions">
						{#if favorite}
							<button
								class="favorite ba-control ba-icon"
								aria-label={localize('task.detail.actions.favorite', zh ? '收藏任务' : 'Favorite task')}
								aria-describedby={description}
								title={localize('task.detail.actions.favorite', zh ? '收藏任务' : 'Favorite task')}
								aria-pressed={!!task.is_favorite}
								disabled={board.pending.has(key) || board.props.paused}
								onclick={() => {
									if (board.editable(task) && !session.guest)
										void board.run(
											key,
											() => board.props.onupdate(task, { is_favorite: !task.is_favorite }),
											'saved',
										)
								}}
							>
								<Star size={16} fill={task.is_favorite ? 'currentColor' : 'none'} />
							</button>
						{/if}
						{#if orderable && !locked}
							<button
								class="handle ba-control ba-icon"
								aria-label={zh ? '调整顺序' : 'Reorder'}
								aria-describedby={description}
								title={zh ? '拖动或点击调整顺序' : 'Drag or select to reorder'}
								disabled={busy}
								onpointerdown={(e) => begin(e, i)}
								onpointermove={drag}
								onlostpointercapture={cancel}
								onpointercancel={cancel}
								onpointerup={finish}
								onclick={(e) => {
									if (!suppress || !e.detail) moving = task
								}}
							>
								<GripVertical size={17} />
							</button>
						{/if}
					</div>
				{/if}
			</li>
		{/each}
	</ol>
</div>
{#if grip}
	<div
		class="marker"
		style:top={grip.top + 'px'}
		style:left={grip.left + 'px'}
		style:width={grip.width + 'px'}
	>
		{#if grip.target !== grip.index}
			<span>
				{zh
					? `本页第 ${grip.target + 1} 项，共 ${tasks.length} 项`
					: `Position ${grip.target + 1} of ${tasks.length}`}
			</span>
		{/if}
	</div>
{/if}
{#if moving && orderable}
	{const task = $derived(moving)}
	{const index = $derived(tasks.findIndex((t) => t.id === task.id))}
	<Drawer
		title={zh ? '调整本页顺序' : 'Reorder this page'}
		closeLabel={t('close')}
		dismiss={() => (moving = undefined)}
	>
		<p>{task.title}</p>
		<div class="ba-row">
			<button class="ba-control" disabled={busy || index <= 0} onclick={() => move(task, 0)}>
				<ChevronsUp size={16} />{t('top')}
			</button>
			<button class="ba-control" disabled={busy || index <= 0} onclick={() => move(task, index - 1)}>
				<ArrowUp size={16} />{t('up')}
			</button>
			<button
				class="ba-control"
				disabled={busy || index < 0 || index >= tasks.length - 1}
				onclick={() => move(task, index + 1)}
			>
				<ArrowDown size={16} />{t('down')}
			</button>
			<button
				class="ba-control"
				disabled={busy || index < 0 || index >= tasks.length - 1}
				onclick={() => move(task, tasks.length - 1)}
			>
				<ChevronsDown size={16} />{t('bottom')}
			</button>
		</div>
		{@render orderError()}
	</Drawer>
{/if}

<style>
	.ba-issue.order-error {
		margin: 0.5rem;
		padding: 0.5rem 0.75rem;
		border-inline-start: 3px solid var(--ba-danger);
		background: color-mix(in srgb, var(--ba-danger) 6%, var(--paper));
		color: var(--ink);
		line-height: 1.45;
	}
	.list {
		flex: 1;
		overflow: auto;
		overscroll-behavior: contain;
	}
	ol {
		max-width: 1260px;
		margin: 0 auto;
		list-style: none;
		padding-inline: var(--ba-edge);
	}
	li {
		display: grid;
		grid-template-columns: auto minmax(0, 1fr) auto auto;
		gap: 8px;
		align-items: center;
		padding: 11px 6px 11px calc(var(--depth) * 1.6rem);
		border-bottom: 1px solid var(--line);
		position: relative;
	}
	li::before {
		content: '';
		position: absolute;
		inset: 10px auto 10px 0;
		width: 3px;
		background: var(--mark, transparent);
	}
	li:hover,
	li:focus-within {
		background: var(--surface);
	}
	.entry,
	.name {
		min-width: 0;
		overflow-wrap: anywhere;
	}
	.name {
		text-align: start;
		font-size: 1.04rem;
		line-height: 1.45;
		font-weight: 650;
		min-height: 31px;
	}
	.source {
		color: var(--blue);
		text-decoration: underline;
		text-underline-offset: 3px;
		min-height: 32px;
	}
	@media (pointer: coarse) {
		.source {
			min-height: 44px;
		}
	}
	.name:hover {
		color: var(--blue);
	}
	.done .name {
		color: var(--muted);
		text-decoration: line-through;
	}
	.top,
	.subject,
	.meta {
		display: flex;
		align-items: center;
		gap: 6px;
		min-width: 0;
	}
	.top,
	.meta {
		flex-wrap: wrap;
		color: var(--muted);
		font-size: 0.8rem;
	}
	.top i {
		background: var(--blue);
		width: 6px;
		height: 6px;
		border-radius: 50%;
	}
	.id {
		font: 650 0.78rem var(--mono);
		letter-spacing: 0.025em;
	}
	small {
		font-size: 0.8rem;
	}
	.meta {
		gap: 4px 14px;
	}
	.meta:empty {
		display: none;
	}
	.meta span,
	time {
		display: inline-flex;
		align-items: center;
		gap: 5px;
		font-size: 0.81rem;
	}
	time {
		color: var(--muted);
		margin-left: auto;
	}
	.late {
		color: var(--error);
	}
	.tag {
		padding: 1px 5px;
		border-inline-start: 3px solid var(--label, var(--muted));
		background: var(--dim);
	}
	progress {
		width: 56px;
		height: 5px;
		accent-color: var(--blue);
	}
	.row-actions {
		grid-column: 4;
		display: flex;
		align-items: center;
	}
	.handle {
		touch-action: none;
		cursor: grab;
	}
	.handle,
	.favorite {
		color: var(--muted);
	}
	.favorite[aria-pressed='true'] {
		color: var(--ink);
	}
	.space {
		width: 36px;
	}
	.lifted {
		opacity: 0.52;
	}
	.marker {
		position: fixed;
		pointer-events: none;
		z-index: 3;
		border-top: 3px solid var(--blue);
	}
	.marker span {
		float: inline-end;
		padding: 4px 8px;
		color: var(--surface);
		background: var(--ink);
		font: 600 0.78rem var(--mono);
	}
	.context {
		background: color-mix(in srgb, var(--blue) 6%, var(--surface));
	}
	button:disabled {
		opacity: 0.45;
	}
	@container board (max-width:680px) {
		ol {
			padding-inline: 6px;
		}
		li {
			grid-template-columns: auto minmax(0, 1fr) auto;
			gap: 2px 3px;
			padding: 8px 0 8px calc(var(--depth) * 0.45rem);
		}
		time {
			grid-row: 2;
			grid-column: 2;
			margin: 0;
		}
		.row-actions {
			grid-column: 3;
			grid-row: 1;
		}
		.name {
			min-height: 42px;
		}
	}
	@media (pointer: coarse) {
		.handle,
		.favorite {
			min-width: 44px;
			min-height: 44px;
		}
	}
</style>
