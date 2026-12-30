<script lang="ts">
	import { Check, Inbox, ChevronLeft, ChevronRight, Ellipsis, Plus, X } from '@lucide/svelte'
	import {
		defaultRangeExtractor,
		elementScroll,
		observeElementOffset,
		observeElementRect,
		Virtualizer,
		type VirtualItem,
	} from '@tanstack/virtual-core'
	import { onMount, tick, untrack } from 'svelte'
	import { isFull, remainingSlots, quickTitles } from './cards'
	import type { BoardDrag } from './drag.svelte'
	import type { BoardModel, Column } from './model.svelte'
	import TaskCard from './TaskCard.svelte'
	import Preview from '../quick/Preview.svelte'
	import { parse, parseDraft, type Plan } from '../quick/parse'
	import type { Task } from './types'
	import { observeLane } from './laneVisibility'
	import { coverRange } from './coverRange'
	import { creationTimeRemaining } from '../core/creation'

	let {
		board,
		column,
		order,
		drag,
	}: {
		board: BoardModel
		column: Column
		order: number
		drag: BoardDrag
	} = $props()

	let t = $derived(board.t)
	let lane = $derived(column.lane)
	let active = $derived(board.active?.id === lane.id)
	let name = $derived(board.mask ? t('lane') : lane.title || t('lane'))
	let full = $derived(isFull(lane))
	let loadKey = $derived('load:' + lane.id)
	let loading = $derived(board.pending.has(loadKey))
	let createKey = $derived('create:' + lane.id)
	let creating = $derived(board.pending.has(createKey))
	let owner = $state<HTMLElement>()
	let viewport = $state<HTMLDivElement>()
	let editor = $state<HTMLTextAreaElement>()
	let composing = false
	let review = $state.raw<{ parsed: Plan; draft: string }>()
	let visible = $state(untrack(() => order < (window.innerWidth <= 560 ? 1 : 5) || board.layout === 'ledger'))
	let pinned = $state(false)
	let nearby = $state(false)
	// Keep controls that affect a column's scroll extent after vertical scrolling.
	// Empty offscreen hit areas retain the lane's geometry and keyboard target.
	let scrolled = $state(false)
	let items = $state.raw<VirtualItem[]>([])
	let first = $state(0)
	let last = $state(0)
	let focusGeneration = 0
	let total = $state(0)
	let rows = $derived(column.rows)
	let hidden = $derived(column.loaded - column.cards.length)
	let shown = $derived(active || visible || pinned || board.jump?.lane === lane.id)
	let covers = $derived(
		!board.mask &&
			!board.grouped &&
			board.display.showCovers &&
			board.layout !== 'ledger' &&
			board.display.density !== 'compact',
	)
	let mounted = $derived(shown || (nearby && covers))
	let quick = $derived(board.quick === lane.id && board.manual && board.write)
	let canFold = $derived(board.canFold && !quick && !review && !creating)
	let folded = $derived(canFold && board.folded.has(lane.id))
	let isMain = $derived(!board.mask && board.props.view.default_bucket_id === lane.id)
	let isDone = $derived(!board.mask && board.props.view.done_bucket_id === lane.id)
	let caption = $derived(
		[isMain ? t('primaryLane') : '', isDone ? t('doneLane') : ''].filter(Boolean).join(' · '),
	)
	let label = $derived(order + 1 + ' · ' + name + (caption ? ' · ' + caption : ''))
	let foldTitle = $derived(t(folded ? 'unfoldLane' : 'foldLane') + ' ' + label)
	async function fold() {
		if (!canFold || drag.moving) return
		const expand = folded
		board.setFold(lane.id, !expand)
		if (expand) board.jump = { lane: lane.id, instant: true }
		await tick()
		if (!board.closed && owner?.isConnected) {
			const target = owner.querySelector<HTMLButtonElement>('[data-fold]')
			target?.focus({ preventScroll: true })
			target?.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' })
		}
	}

	let controls = $derived(
		mounted ||
			scrolled ||
			quick ||
			review !== undefined ||
			drag.mark?.lane.id === lane.id ||
			board.lanes.length <= 6,
	)
	let draft = $derived(board.quickDrafts.get(lane.id) ?? '')
	let titles = $derived(board.props.oncreatebatch ? quickTitles(draft) : [draft])
	let multiline = $derived(!!board.props.oncreatebatch && draft.includes('\n'))
	let blocked: 'batchMax' | 'batchFull' | null = $derived(
		titles.length > 100 ? 'batchMax' : titles.length > remainingSlots(lane) ? 'batchFull' : null,
	)
	let inputError = $derived(board.errors.get(createKey))
	let taskCreation = $derived(board.taskCreations.get(lane.id))
	let expired = $state(false)
	let checking = $state(false)
	let checkResult = $state<'creationChecked' | 'creationCheckFailed'>()
	let retryIssue: 'creationNoRetry' | 'creationConflict' | 'creationExpired' | undefined = $derived(
		taskCreation?.unavailable ??
			(expired ? 'creationExpired' : !taskCreation?.receipt ? 'creationNoRetry' : undefined),
	)
	$effect(() => {
		const receipt = taskCreation?.receipt
		expired = false
		if (!receipt || !quick) return
		const time = creationTimeRemaining(receipt)
		expired = time <= 0
		const timer = setTimeout(() => (expired = true), Math.max(0, time))
		return () => clearTimeout(timer)
	})

	function paint(instance: Virtualizer<HTMLDivElement, HTMLElement>) {
		total = instance.getTotalSize()
		items = instance.getVirtualItems()
		if (instance.range) {
			first = instance.range.startIndex - instance.options.overscan
			last = instance.range.endIndex + instance.options.overscan
		}
	}

	// Every Virtualizer creates its own memoized measurement and observer
	// functions. Defer that work for inactive columns, and reuse the instance
	// (including its scroll offsets) after the first visit.
	let instance: Virtualizer<HTMLDivElement, HTMLElement> | undefined
	function virtualizer() {
		return (instance ??= new Virtualizer<HTMLDivElement, HTMLElement>({
			count: 0,
			// Give the first visible batch a conservative vertical estimate.
			// Observer setup and exact measurements run in this same JS turn.
			initialRect: { width: 0, height: Math.max(100, window.innerHeight - 200) },
			getScrollElement: () => viewport ?? null,
			getItemKey: (i) => i,
			estimateSize: () => 96,
			observeElementRect,
			observeElementOffset,
			scrollToFn: elementScroll,
			overscan: window.innerWidth <= 560 ? 1 : 2,
			// Keep row measurements outside the resize notification that triggered a relayout.
			useAnimationFrameWithResizeObserver: true,
			onChange: paint,
		}))
	}

	$effect.pre(() => {
		if (!controls || folded) return
		const entries = rows
		const estimate = board.grouped ? 73 : board.layout === 'ledger' ? 66 : 100
		const illustrated = covers
		// Match Cover's reserved aspect ratio. Measuring a photo for the
		// first time should not add another card's height to the scrollbar.
		const laneWidth = window.innerWidth <= 600 ? window.innerWidth - 39 : board.display.width
		const withCover = estimate + Math.round((laneWidth - 28) / 2.45)
		untrack(() => {
			const list = virtualizer()
			list.setOptions({
				...list.options,
				count: entries.length,
				rangeExtractor: illustrated
					? coverRange(window.innerWidth <= 560 ? 4 : 6, (i) => {
							const row = entries[i]
							return (
								!!row?.task.cover_image_attachment_id &&
								!!list.elementsCache.get(row.key)?.querySelector('.cover img')
							)
						})
					: defaultRangeExtractor,
				getItemKey: (i) => entries[i]?.key ?? i,
				estimateSize: (i) => {
					const row = entries[i]
					return illustrated && row?.task.cover_image_attachment_id && !row.context ? withCover : estimate
				},
			})
			paint(list)
		})
	})

	function measure(element: HTMLElement) {
		const list = virtualizer()
		// Let every row attach first. Reading heights during each row's
		// mount can otherwise flush styles before its siblings are ready.
		let live = true
		queueMicrotask(() => {
			if (live && element.isConnected) list.measureElement(element)
		})
		return () => {
			live = false
			list.measureElement(null)
		}
	}

	onMount(() => {
		// The narrow layout exposes a thin edge of the next station. Do not
		// activate an entire virtualizer just to paint that decorative strip.
		if (!owner) return
		return observeLane(owner, (intersecting, keep = false) => {
			if (!intersecting) scrolled = (viewport?.scrollTop ?? 0) > 0
			nearby = keep
			visible = intersecting
		})
	})

	// Inactive columns retain estimates and scroll offsets without holding
	// resize/scroll listeners. Observe only columns that may paint or jump.
	$effect(() => {
		if (!mounted || !viewport) return
		return untrack(() => {
			const list = virtualizer()
			const end = list._didMount()
			let live = true
			queueMicrotask(() => {
				if (live && viewport?.isConnected) list._willUpdate()
			})
			return () => {
				live = false
				end()
			}
		})
	})

	function focusEntry(index: number, family = false) {
		const entry = rows[index]
		if (!entry || !viewport) return
		const from = document.activeElement
		const generation = ++focusGeneration
		const focus = () => {
			if (!viewport?.isConnected || rows[index]?.key !== entry.key || generation !== focusGeneration) return
			if (document.activeElement !== from && document.activeElement !== document.body) return
			const node = viewport.querySelector<HTMLElement>('[data-row="' + index + '"]')
			const target =
				(family && node?.querySelector<HTMLElement>('[data-focus-target]')) ||
				node?.querySelector<HTMLElement>('[data-open], [data-focus-target]')
			if (target && target !== document.activeElement) target.focus({ preventScroll: true })
		}
		// Native modal close normally restores an already-visible card.
		// Avoid synchronous scroll-range reads when nothing needs scrolling.
		const cell = items.find((item) => item.index === index)
		const list = virtualizer()
		const top = list.scrollOffset ?? 0
		if (cell && cell.start >= top && cell.end <= top + (list.scrollRect?.height ?? 0)) {
			focus()
			return
		}
		list.scrollToIndex(index, {
			align: 'auto',
			behavior: 'instant',
			onSettled: (reached) => {
				if (reached) void tick().then(focus)
			},
		})
		// Near moves can focus immediately. Far jumps need the virtual range to settle first.
		focus()
	}

	function focusByKey(event: KeyboardEvent) {
		if (event.isComposing || event.altKey || event.shiftKey || event.ctrlKey || event.metaKey) return
		const element = event.target as HTMLElement
		if (!element.matches('[data-open], [data-focus-target]')) return
		const index = Number(element.closest<HTMLElement>('[data-row]')?.dataset.row)
		if (!Number.isInteger(index)) return
		const next: Record<string, number> = {
			Home: 0,
			End: rows.length - 1,
			ArrowUp: index - 1,
			ArrowDown: index + 1,
		}
		if (Object.hasOwn(next, event.key)) {
			event.preventDefault()
			void focusEntry(next[event.key])
		}
	}

	$effect(() => {
		const jump = board.jump
		if (!jump || jump.lane !== lane.id || !owner || !viewport) return
		const index = jump.task === undefined ? -1 : rows.findIndex((row) => row.task.id === jump.task)
		tick().then(() => {
			if (board.jump !== jump || !owner?.isConnected || board.closed) return
			if (jump.editor) editor?.focus({ preventScroll: true })
			else if (index >= 0) focusEntry(index, jump.target === 'family')
			else if (jump.focus) owner.querySelector('h2')?.focus({ preventScroll: true })
			if (board.jump === jump) board.jump = null
		})
	})

	function closeReview() {
		review = undefined
		void tick().then(() => editor?.focus({ preventScroll: true }))
	}
	function finish(tasks: Task[]) {
		if (review?.draft === draft) board.quickDrafts.delete(lane.id)
		if (tasks.length)
			board.inform(tasks.some((task) => !board.index.loaded.has(task.id!)) ? 'createdHidden' : 'created')
		closeReview()
	}
	async function submit() {
		if (creating || composing || review || taskCreation || blocked || !board.addable(lane)) return
		const s = board.props.session
		if (s && !s.guest && !board.mask && titles.length) {
			board.errors.delete(createKey)
			const parsed = board.props.oncreatebatch
				? parseDraft(draft, s.user.settings)
				: parse(titles, s.user.settings)
			if (parsed) {
				review = { parsed, draft }
				return
			}
		}
		const keepFocus = owner?.contains(document.activeElement)
		await board.create(lane.id)
		if (keepFocus && owner?.contains(document.activeElement)) editor?.focus({ preventScroll: true })
	}
	async function retryCreation() {
		if (creating || checking || !taskCreation || retryIssue) return
		const from = document.activeElement
		checkResult = undefined
		await board.create(lane.id, true)
		await tick()
		if (document.activeElement === from || (!from?.isConnected && document.activeElement === document.body))
			editor?.focus({ preventScroll: true })
	}
	async function checkCreation() {
		const read = board.props.onrefreshbuckets
		if (creating || checking || !taskCreation || !read) return
		checking = true
		checkResult = undefined
		try {
			await read()
			checkResult = 'creationChecked'
		} catch {
			checkResult = 'creationCheckFailed'
		} finally {
			checking = false
		}
	}
	function cancel() {
		if (creating || checking) return
		if (taskCreation && !window.confirm(t('creationDiscardWarning'))) return
		board.taskCreations.delete(lane.id)
		board.quickDrafts.delete(lane.id)
		board.errors.delete(createKey)
		checkResult = undefined
		board.quick = null
		owner?.querySelector<HTMLButtonElement>('[data-add]')?.focus()
	}
	function inputKey(event: KeyboardEvent) {
		if (composing || event.isComposing || event.keyCode === 229) return
		if (
			event.key === 'Enter' &&
			board.props.oncreatebatch &&
			(event.shiftKey || (multiline && !event.ctrlKey && !event.metaKey))
		)
			return
		if (event.key === 'Enter' || event.key === 'Escape') {
			event.preventDefault()
			event.stopPropagation()
			if (event.key === 'Enter') void submit()
			else cancel()
		}
	}

	async function load() {
		const more = board.props.onloadmore
		if (!more) return
		const trigger = document.activeElement
		const previous = new Set(rows.map((row) => row.key))
		const loaded = await board.run(loadKey, () => more(lane.id))
		if (!loaded || board.props.paused) return
		await tick()
		if (document.activeElement !== trigger && document.activeElement !== document.body) return
		const next = rows.findIndex((row) => !row.context && !previous.has(row.key))
		if (next >= 0) focusEntry(next)
		else if (!trigger?.isConnected) owner?.querySelector('h2')?.focus({ preventScroll: true })
	}
</script>

<section
	class={[
		'lane',
		{
			active,
			full,
			folded,
			target: drag.mark?.lane.id === lane.id,
			compact: board.display.density === 'compact',
		},
	]}
	aria-label={name}
	data-lane={board.mask ? undefined : lane.id}
	style:flex-basis={folded ? 'max(46px, 2rem)' : undefined}
	style:min-width={folded ? 'max(46px, 2rem)' : undefined}
	bind:this={owner}
	onfocusin={() => {
		pinned = true
		board.targetLane = lane.id
	}}
	onfocusout={(event) => {
		if (!owner?.contains(event.relatedTarget as Node | null)) pinned = false
	}}
>
	{#if folded}
		<button
			data-fold={board.mask ? undefined : lane.id}
			class="restore"
			aria-label={foldTitle}
			title={foldTitle}
			aria-expanded="false"
			onclick={fold}
		>
			<b>{String(order + 1).padStart(2, '0')}</b>
			<ChevronRight class="flow-icon" size={18} />
			<span>{name}</span>
			{#if board.account.counts || lane.limit}<small>{column.total}</small>{/if}
		</button>
	{:else if controls}<header>
			<button
				class="ba-control number"
				aria-label={t('chooseLane') + ' ' + name}
				aria-pressed={active}
				onclick={() => (board.jump = { lane: lane.id })}
			>
				{String(order + 1).padStart(2, '0')}
			</button>
			<h2 tabindex="-1">
				{#if canFold}
					<button
						class="fold"
						data-fold={board.mask ? undefined : lane.id}
						title={foldTitle}
						aria-label={foldTitle}
						aria-expanded="true"
						onclick={fold}
					>
						<span>{name}</span>
						{#if isMain}<Inbox size={13} aria-hidden="true" />{/if}
						{#if isDone}<Check size={14} aria-hidden="true" />{/if}
						{#if !caption}<ChevronLeft class="flow-icon" size={14} />{/if}
					</button>
				{:else}{name}{/if}
			</h2>
			{#if !board.mask}
				{#if board.account.counts || lane.limit || board.filtered || board.focused}
					<span class="count" title={t('total')}>
						{#if board.filtered || board.focused}{column.cards.length}/{/if}{column.total}
						{#if lane.limit}<span>/{lane.limit}</span>{/if}
					</span>
				{/if}
				{#if board.openable(lane)}
					<button
						class={['ba-control', 'icon', { draft: Boolean(draft) }]}
						data-add={lane.id}
						aria-label={t('create') + ' · ' + name}
						title={t('create')}
						onclick={() => board.add(lane)}
					>
						<Plus size={19} />
					</button>
				{/if}
				{#if board.manual && board.props.onupdatebucket}
					<button
						class="ba-control icon"
						aria-label={t('editLane') + ' · ' + label}
						title={t('editLane')}
						onclick={() => (board.tool = { kind: 'lane', lane: lane.id })}
					>
						<Ellipsis size={18} />
					</button>
				{/if}
			{/if}
		</header>

		{#if quick}
			<div class="composer">
				<textarea
					rows={multiline ? Math.min(5, draft.split('\n').length) : 1}
					enterkeyhint={multiline ? 'enter' : 'done'}
					bind:this={editor}
					class="ba-field"
					aria-label={t('title')}
					aria-disabled={creating || !!review}
					readonly={creating || !!review || !!taskCreation}
					placeholder={t('title')}
					value={draft}
					onkeydown={inputKey}
					oncompositionstart={() => (composing = true)}
					oncompositionend={() => (composing = false)}
					onblur={() => (composing = false)}
					oninput={(event) => {
						board.quickDrafts.set(lane.id, event.currentTarget.value)
						board.errors.delete(createKey)
					}}></textarea>
				{#if board.props.oncreatebatch && !taskCreation}
					<p class="paste-hint" aria-live="polite">
						{#if multiline}<b>{titles.length} / 100</b> {t('batchHint')}{:else}{t('pasteHint')}{/if}
					</p>
				{/if}
				{#if taskCreation}
					<p class="ba-issue" role="alert">{t('uncertain')} {retryIssue ? t(retryIssue) : ''}</p>
					{#if checkResult}<p class="paste-hint" role="status">{t(checkResult)}</p>{/if}
				{:else if blocked}<p class="ba-issue" role="alert">{t(blocked)}</p>{:else if inputError}<p
						class="ba-issue"
						role="alert"
					>
						{t(inputError)}
					</p>{/if}
				<div class="ba-row">
					{#if taskCreation}
						{#if !retryIssue}
							<button
								class="ba-control ba-solid"
								aria-disabled={creating || checking}
								onclick={retryCreation}
							>
								{creating ? t('saving') : t('creationRetry')}
							</button>
						{/if}
						{#if board.props.onrefreshbuckets}
							<button class="ba-control" aria-disabled={creating || checking} onclick={checkCreation}>
								{t('creationCheck')}
							</button>
						{/if}
					{:else}<button
							class="ba-control ba-solid"
							aria-disabled={creating || full}
							disabled={!!blocked}
							onclick={submit}
						>
							<Plus size={16} />
							{full ? t('full') : creating ? t('saving') : t('add')}
							{#if titles.length > 1}<b>{titles.length}</b>{/if}
						</button>{/if}
					<button class="ba-control" aria-disabled={creating || checking} onclick={cancel}>
						<X size={15} />
						{t(taskCreation ? 'creationDiscard' : 'cancel')}
					</button>
				</div>
			</div>
		{/if}
		{#if review && board.props.session && !board.mask}
			<Preview
				session={board.props.session}
				lang={board.props.lang}
				guard={board.props.guard}
				source={board.props.project}
				parsed={review.parsed}
				draft={review.draft}
				options={{ bucket_id: lane.id }}
				close={closeReview}
				{finish}
			/>
		{/if}
		{#if hidden > 0 && !board.mask}
			<div class="scope">
				{board.focused && !board.filtered
					? board.props.lang === 'zh-CN'
						? `${hidden} 张已加载卡片不在当前任务组中`
						: `${hidden} loaded ${hidden === 1 ? 'card' : 'cards'} outside this family`
					: `${t('focusHidden')} ${hidden}`}
			</div>
		{/if}
		<div
			class="viewport"
			data-viewport={board.mask ? undefined : lane.id}
			bind:this={viewport}
			role="region"
			aria-label={t('cards') + ' · ' + name}
		>
			{#if rows.length}
				<div role="list" class="rows" style:height={total + 'px'}>
					{#if mounted}
						{#each items as item (item.key)}
							{const row = $derived(rows[item.index])}
							{#if row}
								<div
									data-row={item.index}
									data-index={item.index}
									class="item"
									role="listitem"
									inert={!shown || item.index < first || item.index > last}
									aria-posinset={item.index + 1}
									aria-setsize={rows.length}
									style:transform={'translateY(' + item.start + 'px)'}
									{@attach measure}
								>
									<TaskCard {board} {row} {lane} {drag} {focusByKey} />
								</div>
							{/if}
						{/each}
					{/if}
				</div>
			{:else}
				<div class="empty">
					{drag.moving
						? t('drag')
						: board.focused && !board.filtered
							? t('noFamilyHere')
							: column.loaded
								? t('noMatches')
								: t('empty')}
				</div>
			{/if}
			{#if column.more && !board.mask}
				<div class="foot">
					<span>{t('loaded')} {column.loaded}/{column.total}</span>
					{#if board.props.onloadmore}
						<button class="ba-control" aria-disabled={loading} onclick={load}>
							{loading ? t('loading') : board.errors.has(loadKey) ? t('retry') : t('load')}
						</button>
					{/if}
					{#if board.errors.has(loadKey)}<span class="ba-issue" role="alert">{t('loadFailed')}</span>{/if}
				</div>
			{/if}
			{#if board.openable(lane) && !quick}
				<button class="ba-control add" onclick={() => board.add(lane)}>
					<Plus size={16} />
					{t('create')}
				</button>
			{:else if full && !board.mask}
				<div class="scope">{t('full')}</div>
			{/if}
		</div>
	{/if}
</section>

<style>
	.restore,
	.fold {
		background: none;
		border: 0;
		color: inherit;
		font: inherit;
		cursor: pointer;
		display: flex;
		align-items: center;
		padding: 0;
		width: 100%;
		text-align: start;
	}
	.restore {
		gap: 10px;
		min-height: 0;
		flex-direction: column;
		height: 100%;
		background: var(--surface);
		border-block-end: 3px solid currentColor;
		padding-block-end: 0.5rem;
		overflow: hidden;
	}
	.restore b {
		display: grid;
		place-items: center;
		width: 100%;
		min-height: 44px;
		font: 800 1rem var(--ba-mono);
		color: white;
		background: #1b2024;
	}
	.restore:is(:hover, :focus-visible) b,
	.active .restore b {
		color: #14171b;
		background: var(--accent);
	}
	.restore span {
		writing-mode: vertical-rl;
		overflow: hidden;
		white-space: nowrap;
		text-overflow: ellipsis;
		font-weight: 740;
		line-height: 1.35;
		min-height: 0;
	}
	.restore small {
		margin-top: auto;
		font: 650 0.76rem var(--ba-mono);
		overflow-wrap: anywhere;
		max-width: 100%;
		text-align: center;
	}
	.restore :global(svg),
	.fold :global(svg) {
		flex: none;
	}
	.fold :global(svg) {
		opacity: 0.6;
	}
	.fold:is(:hover, :focus-visible) :global(svg) {
		opacity: 1;
	}
	.fold {
		min-height: 39px;
		padding-block: 6px;
		gap: 3px;
	}
	.fold span {
		min-width: 0;
		overflow-wrap: anywhere;
	}
	header h2:has(.fold) {
		padding: 0;
	}
	header .fold:focus-visible {
		outline-offset: -2px;
	}
	.active .fold:focus-visible {
		outline-color: var(--accent);
	}
	.lane {
		display: flex;
		flex-direction: column;
		min-width: 0;
		min-height: 0;
		max-height: 100%;
		height: 100%;
		/* Responsive basis is supplied by .ba-track. A flex shorthand here
		   would reset it whenever this chunk loads after the board stylesheet. */
		flex-grow: 0;
		flex-shrink: 0;
		scroll-snap-align: start;
		container: bucket / inline-size;
	}
	header {
		display: flex;
		align-items: center;
		min-width: 0;
		gap: 5px;
		padding-inline-end: 4px;
		background-color: var(--surface);
		color: var(--ink);
		border-bottom: 2px solid currentColor;
		margin-bottom: 4px;
		position: relative;
	}
	header:after {
		content: '';
		position: absolute;
		background: var(--paper);
		bottom: -2px;
		right: 4px;
		width: 27px;
		height: 2px;
		background-image: repeating-linear-gradient(-60deg, currentColor 0 2px, transparent 2px 4px);
	}
	header .number {
		background: #1b2024;
		color: #fff;
		align-self: stretch;
		padding: 2px 8px;
		flex: 0 0 max(43px, 1.65rem);
		min-height: 39px;
		margin-inline-end: 6px;
		font-family: var(--ba-mono);
		font-size: 1.125rem;
		font-weight: 850;
		letter-spacing: -0.06em;
	}
	.active header {
		background-color: #1b2024;
		color: white;
	}
	.active header .number {
		background: var(--accent);
		color: #14171b;
	}
	.active .icon:hover {
		background: #39414a;
		color: white;
	}
	.active header .icon:focus-visible {
		outline-color: var(--accent);
	}
	h2 {
		font: 760 1rem/1.35 var(--ba-font);
		flex: 1;
		margin: 0;
		padding-block: 7px;
		min-width: 0;
		overflow-wrap: anywhere;
		max-height: min(20dvh, 8rem);
		overflow: auto;
	}
	header .icon {
		width: 26px;
		min-width: 26px;
		padding: 0;
	}
	header .draft {
		box-shadow: inset 0 -3px 0 var(--blue);
	}
	.count {
		overflow-wrap: anywhere;
		max-width: 100%;
		font: 650 0.8125rem var(--ba-mono);
		letter-spacing: -0.05em;
		padding: 0.115rem 0.37rem;
		background: color-mix(in srgb, currentColor 8%, transparent);
	}
	.count span {
		font-weight: 450;
	}
	.full .count {
		background: var(--ba-danger);
		color: white;
	}
	.viewport {
		contain: layout style;
		min-height: 0;
		flex: 1;
		overflow: auto;
		overscroll-behavior-y: contain;
		overflow-anchor: none;
		scroll-padding: 7px;
		padding-top: 5px;
		padding-bottom: calc(3rem + env(safe-area-inset-bottom, 0px));
		scrollbar-width: var(--desktop-scrollbar-width, thin);
		scrollbar-color: var(--desktop-scrollbar-colors, var(--line) transparent);
	}
	.viewport:focus-visible {
		outline-offset: -2px;
	}
	.lane.target .viewport {
		background-color: color-mix(in srgb, var(--accent) 11%, transparent);
	}
	.scope,
	.foot {
		font-size: 0.8125rem;
		font-weight: 550;
		color: var(--muted);
		display: flex;
		align-items: center;
		flex-wrap: wrap;
		justify-content: space-between;
		padding: 7px 10px;
		background-color: var(--surface);
		margin-block-end: 6px;
	}
	.rows {
		position: relative;
	}
	.item {
		position: absolute;
		top: 0;
		left: 0;
		right: 0;
		padding-bottom: 9px;
	}
	.compact .item {
		padding-bottom: 5px;
	}
	.composer {
		padding: 9px;
		background: var(--surface);
		border: 1px solid var(--blue);
		margin: 4px 0;
		overflow: auto;
		max-height: 70%;
	}
	.paste-hint {
		font-size: 0.79rem;
		margin: 0 0 0.45rem;
		line-height: 1.4;
		color: var(--muted);
	}
	.composer textarea {
		display: block;
		resize: vertical;
		height: auto;
		max-height: 22dvh;
		line-height: 1.45;
		margin-bottom: 6px;
	}
	.add {
		background: color-mix(in srgb, var(--surface) 64%, transparent);
		border: 1px dashed var(--line);
		width: 100%;
		justify-content: flex-start;
		gap: 6px;
		min-height: 37px;
	}
	.empty {
		display: grid;
		place-items: center;
		font-size: 0.875rem;
		color: var(--muted);
		min-height: 100px;
		background: repeating-linear-gradient(
			-45deg,
			color-mix(in srgb, var(--ink) 4%, transparent) 0 1px,
			transparent 1px 5px
		);
		margin-bottom: 7px;
		border: 1px dashed var(--line);
	}
	@media (pointer: coarse), (max-width: 640px) {
		header .number,
		header .fold,
		header .icon {
			min-height: 44px;
			min-width: 44px;
		}
		header {
			gap: 2px;
		}
		.composer textarea {
			font-size: 1rem;
		}
		.add {
			min-height: 44px;
		}
	}
	@container bucket (max-width: 20rem) {
		header {
			flex-wrap: wrap;
		}
		header .number {
			padding-inline: 3px;
			margin-inline-end: 2px;
		}
		h2 {
			flex-basis: 3rem;
		}
		.count {
			padding-inline: 0.25rem;
			margin-inline-start: auto;
		}
	}
	@container bucket (max-width: 11rem) {
		header {
			justify-content: flex-end;
		}
		h2 {
			flex-basis: calc(100% - 2.2rem);
		}
	}
</style>
