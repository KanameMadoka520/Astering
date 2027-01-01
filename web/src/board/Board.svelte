<script lang="ts">
	import { onMount, tick, untrack } from 'svelte'
	import {
		ChevronLeft,
		ChevronRight,
		Columns2PlusRight,
		Crosshair,
		Eye,
		EyeOff,
		FolderOpen,
		GitBranch,
		Kanban,
		ListFilter,
		Plus,
		Search,
		SlidersHorizontal,
		Star,
		X,
	} from '@lucide/svelte'
	import { direction } from '../i18n/locales'
	import { instance } from '../core/instance'
	import { messages } from '../i18n/messages.svelte'
	import type { Display } from './preferences'
	import type { BoardProps } from './types'
	import { BoardModel } from './model.svelte'
	import { BoardDrag } from './drag.svelte'
	import Column from './Column.svelte'
	import Detail from './Detail.svelte'
	import { prepareBoard } from './prepare'
	import ToolPanel from './ToolPanel.svelte'
	import ViewSelect from './ViewSelect.svelte'
	import ProjectHeading from './ProjectHeading.svelte'
	import Survey from './Survey.svelte'
	import Profile from './Profile.svelte'
	import ScreenshotPreview from './ScreenshotPreview.svelte'
	import { writable } from './cards'
	import { scrolledStation } from './stations'
	import './board.css'

	let props: BoardProps = $props()
	const features = instance()
	const board = new BoardModel(() => props)
	$effect(() =>
		props.guard?.((silent) => {
			if ([...board.pending].some((k) => k.startsWith('create:'))) return false
			if (![...board.quickDrafts.values()].some((draft) => draft.trim())) return true
			return (
				!silent && window.confirm(board.t(board.taskCreations.size ? 'creationDiscardLeave' : 'discardBatch'))
			)
		}),
	)
	$effect(() => {
		if (!writable(props)) untrack(() => board.clearTaskCreations())
	})
	const drag = new BoardDrag(board)
	let incoming = $state.raw<Display>()
	$effect(() => {
		const next = incoming
		if (
			!next ||
			drag.moving ||
			drag.landing ||
			board.quick !== null ||
			board.tool?.kind === 'lane' ||
			board.pending.size ||
			board.drafts.size ||
			board.titleEditors.size ||
			props.selection ||
			board.focus !== null
		)
			return
		if (!props.session?.signal.aborted) board.display = next
		incoming = undefined
	})
	let t = $derived(board.t)
	let rtl = $derived(direction(messages.active) === 'rtl')
	let root = $state<HTMLElement>()
	let track = $state<HTMLDivElement>()
	let rail = $state<HTMLElement>()
	let familyHeading = $state<HTMLHeadingElement>()
	let familyOpener = $state<HTMLButtonElement>()
	let privacyTrigger = $state<HTMLButtonElement>()
	let displayTrigger = $state<HTMLButtonElement>()
	let active = $derived(board.active)
	let position = $derived(board.lanes.findIndex((lane) => lane.id === active?.id))
	let loadingAll = $state(false)
	let mask = $derived(board.mask)
	let ledger = $derived(board.layout === 'ledger')
	let addTo = $derived(
		active && board.openable(active) ? active : board.lanes.find((lane) => board.openable(lane)),
	)
	let previous: number | null = null
	let openedFamily: number | null = null
	let familyEscapeAt = -Infinity
	let favoriteError = $derived(board.errors.get('favorite'))
	let lanesWithMore = $derived(board.columns.filter((column) => column.more))
	let loadedCards = $derived(board.columns.reduce((total, column) => total + column.loaded, 0))
	let missing = $derived(
		board.focused
			? [...(board.index.children.get(board.focused.id) ?? [])].filter((id) => !board.index.loaded.has(id))
			: [],
	)
	let pointerScroll = false
	let frame = 0
	let settlingLane: number | undefined
	let settleTimer = 0

	onMount(() => {
		const timer = setInterval(() => {
			if (!document.hidden) board.now = Date.now()
		}, 60000)
		const stop = board.preferences.watch((value) => (incoming = value))
		const controller = new AbortController()
		const { signal } = controller
		prepareBoard(
			import.meta.url,
			() =>
				!!props.session &&
				!props.session.guest &&
				!props.session.signal.aborted &&
				!board.closed &&
				!props.paused &&
				!mask &&
				!props.selection &&
				!board.tool &&
				!board.quick &&
				!board.pending.size &&
				board.lanes.some((lane) => lane.tasks?.length),
			signal,
		)
		window.addEventListener('keydown', hotkeys, { signal })
		window.addEventListener(
			'storage',
			(event) => {
				if ((!props.session || props.session.guest) && (event.key === board.key || event.key === null))
					board.display = board.preferences.load()
			},
			{ signal },
		)
		document.addEventListener(
			'visibilitychange',
			() => {
				if (!document.hidden) board.now = Date.now()
			},
			{ signal },
		)
		return () => {
			clearInterval(timer)
			cancelAnimationFrame(frame)
			clearTimeout(settleTimer)
			stop()
			controller.abort()
			drag.dispose()
			board.dispose()
		}
	})

	$effect(() => {
		if (props.paused) drag.cancel()
	})

	$effect(() => {
		const focus = board.focus
		if (focus !== null && !board.focused) board.focus = null
		JSON.stringify(board.filters)
		board.transient = new Set()
	})
	$effect(() => {
		const family = board.focus
		if (family === null) return
		const from = document.activeElement
		void tick().then(() => {
			if (board.focus !== family || props.paused || !familyHeading?.isConnected) return
			if (document.activeElement === from || document.activeElement === document.body) familyHeading.focus()
		})
	})

	$effect(() => {
		const selected = props.selection
		untrack(() => {
			if (selected === null && previous !== null) {
				if (openedFamily === previous && board.focus === previous) {
					const closedFamily = previous
					void tick().then(() => {
						if (
							props.selection === null &&
							board.focus === closedFamily &&
							!mask &&
							!props.paused &&
							familyOpener?.isConnected
						)
							familyOpener.focus()
					})
				} else if (location.hash) {
					// History traversal restores its fragment after popstate.
					// Wait for that focus before returning to the board card.
					const anchor = board.lastCard
					const fragment = document.getElementById(location.hash.slice(1))
					const from = document.activeElement
					requestAnimationFrame(() => {
						if (board.closed || board.lastCard !== anchor || props.selection !== null) return
						const active = document.activeElement
						if (active === from || active === document.body || active === fragment) board.returnToCard()
						else board.lastCard = null
					})
				} else board.returnToCard()
				openedFamily = null
			}
			// A retry reopens the existing route without another card click.
			else if (selected !== null && selected !== openedFamily) {
				openedFamily = null
				if (previous === null && !board.lastCard) board.rememberCard(selected)
			}
			previous = selected
		})
	})

	// Read stable bounds before changing the active station. Reading them
	// afterwards can force layout of the new column before it has mounted.
	function centerLane(id: number, animate: boolean) {
		if (!track || ledger) return false
		const target = track.querySelector<HTMLElement>('[data-lane="' + id + '"]')
		if (!target) return false
		const box = track.getBoundingClientRect()
		const lane = target.getBoundingClientRect()
		if (lane.left < box.left || lane.right > box.right || box.width < 630) {
			const offset = rtl ? lane.right - box.right : lane.left - box.left
			// A narrow board is a pager. A station tap should land immediately,
			// leaving momentum scrolling to touch swipes. On a wide board only
			// animate short hops so we do not mount every intermediate lane.
			const motion =
				animate &&
				box.width >= 630 &&
				Math.abs(offset) <= box.width * 1.5 &&
				!matchMedia('(prefers-reduced-motion: reduce)').matches
			const interrupted = pointerScroll && box.width < 630 && Math.abs(offset) > 1
			pointerScroll = false
			if (Math.abs(offset) > 0.5)
				track.scrollTo({ left: track.scrollLeft + offset, behavior: motion ? 'smooth' : 'instant' })
			if (interrupted) {
				// A touch fling can finish after a station has already been selected.
				// Correct the position after it settles unless another gesture takes over.
				settlingLane = id
				waitForTrack()
			} else if (settlingLane !== id) stopSettling()
		}
		return true
	}
	function stopSettling() {
		clearTimeout(settleTimer)
		settlingLane = undefined
	}
	function waitForTrack() {
		clearTimeout(settleTimer)
		if (settlingLane !== undefined) settleTimer = window.setTimeout(settleStation, 180)
	}
	function settleStation() {
		const id = settlingLane
		stopSettling()
		if (id === undefined || board.closed || props.paused || mask || props.selection !== null) return
		if (board.targetLane === id) centerLane(id, false)
	}
	function startScrolling() {
		stopSettling()
		pointerScroll = true
	}

	$effect(() => {
		const jump = board.jump
		if (!jump) return
		board.targetLane = jump.lane
		untrack(() => board.setFold(jump.lane, false))
		tick().then(() => {
			if (board.closed || (board.jump && board.jump !== jump) || ledger) return
			if (!centerLane(jump.lane, !jump.instant && !jump.focus && !jump.editor)) board.jump = null
		})
	})

	let centered: number | undefined
	function centerRail(id: number) {
		if (!rail) return
		const node = rail.querySelector<HTMLElement>('[data-station="' + id + '"]')
		if (!node) return
		// A freshly mounted rail already exposes its first station.
		const first = centered === undefined
		centered = id
		if (first && node === rail.firstElementChild) return
		const parent = rail.getBoundingClientRect()
		const item = node.getBoundingClientRect()
		if (item.left < parent.left + 2 || item.right > parent.right - 2) {
			rail.scrollLeft += item.left - parent.left - (parent.width - item.width) / 2
		}
		if (item.top < parent.top || item.bottom > parent.bottom) {
			rail.scrollTop += item.top - parent.top - (parent.height - item.height) / 2
		}
	}
	$effect(() => {
		if (active && active.id !== centered) centerRail(active.id)
	})

	function onScroll() {
		if (settlingLane !== undefined) waitForTrack()
		if (!track || ledger || frame || !pointerScroll) return
		frame = requestAnimationFrame(() => {
			frame = 0
			if (!track || board.closed || !pointerScroll) return
			const nearest = track.children[scrolledStation(track, position, rtl)]
			if (nearest instanceof HTMLElement) board.targetLane = Number(nearest.dataset.lane)
		})
	}

	// Mobile browsers may defer :active while deciding whether this is a
	// swipe. Give a press cue, while leaving navigation to native click.
	function pressStation(event: PointerEvent) {
		if (!event.isPrimary || event.pointerType === 'mouse') return
		rail?.querySelector('[data-held]')?.removeAttribute('data-held')
		if (event.type === 'pointerdown' && event.target instanceof Element)
			event.target.closest('[data-station]')?.setAttribute('data-held', '')
	}

	function go(index: number, focus = false) {
		const lane = board.lanes[index]
		if (!lane) return
		if (!board.jump && !board.folded.has(lane.id) && centerLane(lane.id, !focus)) {
			centerRail(lane.id)
			board.targetLane = lane.id
		} else board.jump = { lane: lane.id, instant: focus }
		if (focus) rail?.querySelector<HTMLElement>('[data-station="' + lane.id + '"]')?.focus()
	}
	let linkedBucket: number | undefined
	$effect(() => {
		const id = props.anchorBucket
		if (!id) {
			linkedBucket = undefined
			return
		}
		if (!Number.isSafeInteger(id) || id < 1 || linkedBucket === id) return
		const index = board.lanes.findIndex((lane) => lane.id === id)
		if (index < 0) return
		linkedBucket = id
		untrack(() => go(index))
	})
	function stationKey(event: KeyboardEvent, index: number) {
		const step = rtl ? -1 : 1
		const targets: Record<string, number> = {
			ArrowRight: index + step,
			ArrowLeft: index - step,
			Home: 0,
			End: board.lanes.length - 1,
		}
		if (!Object.hasOwn(targets, event.key)) return
		event.preventDefault()
		go(targets[event.key], true)
	}
	function unfocus() {
		const id = board.focus
		board.focus = null
		if (id !== null) board.jumpTo(id, board.focusLane, 'family')
	}
	function openFamily() {
		const id = board.focused?.id
		if (id === undefined || mask || props.paused) return
		openedFamily = id
		familyEscapeAt = -Infinity
		board.lastCard = null
		props.onselect(id)
	}
	function hotkeys(event: KeyboardEvent) {
		if (
			props.paused ||
			event.defaultPrevented ||
			event.isComposing ||
			event.keyCode === 229 ||
			event.repeat ||
			drag.moving
		)
			return
		const target = event.target as HTMLElement
		const dialog = document.querySelector('dialog[open]')
		if (
			event.key === 'Escape' &&
			openedFamily !== null &&
			props.selection === openedFamily &&
			dialog?.classList.contains('detail')
		)
			familyEscapeAt = performance.now()
		if (target.closest('dialog,input,textarea,select,[contenteditable]') || dialog) return
		if (mask) {
			if (event.key === 'Escape') {
				event.preventDefault()
				board.setMask(false)
			}
			return
		}
		if (event.key === 'Escape' && board.focused) {
			event.preventDefault()
			// The next key may arrive just after the drawer unmounts and restores focus.
			if ((target === familyOpener || target === document.body) && performance.now() - familyEscapeAt < 250)
				return
			unfocus()
		}
		if (
			event.altKey &&
			!event.metaKey &&
			!event.ctrlKey &&
			!event.shiftKey &&
			event.key.toLowerCase() === 'n' &&
			addTo &&
			(target === document.body || root?.contains(target))
		) {
			event.preventDefault()
			board.add(addTo)
		}
	}
	async function restoreScreenshot() {
		board.setMask(false)
		await tick()
		if (!root?.isConnected) return
		const trigger = privacyTrigger?.getClientRects().length ? privacyTrigger : displayTrigger
		trigger?.focus()
	}
	async function loadMore() {
		const load = board.props.onloadmore
		if (!load || loadingAll || board.closed) return
		loadingAll = true
		try {
			for (const { lane } of lanesWithMore) {
				if (board.closed || board.focus === null) break
				await board.run('load:' + lane.id, () => load(lane.id))
			}
		} finally {
			loadingAll = false
		}
	}
</script>

<section
	bind:this={root}
	class={[
		'ba-board',
		{ ledger, dragging: drag.moving, masked: mask, 'custom-track': board.display.width !== 316 },
	]}
	aria-label={t('board')}
	inert={props.paused}
	data-board
	data-voice-reference={!mask && !props.paused ? '/projects/' + props.project.id : undefined}
	style:--ba-width={board.display.width + 'px'}
>
	<Survey />
	<div class="ba-header">
		<div class="ba-title">
			<ProjectHeading
				project={props.project}
				masked={mask}
				maskedTitle={t('project')}
				actionLabel={t('info')}
				accessLabel={!board.write && !board.owned
					? t(props.project.is_archived ? 'archived' : 'read')
					: undefined}
				showIndicator
				open={() => (board.tool = { kind: 'info' })}
			/>
			{#if props.onfavorite && !mask}
				<button
					class="ba-control ba-icon ba-star"
					aria-pressed={props.project.is_favorite}
					aria-label={t(props.project.is_favorite ? 'unfavorite' : 'favorite')}
					aria-disabled={board.pending.has('favorite')}
					onclick={() => void board.run('favorite', () => props.onfavorite!(!props.project.is_favorite))}
				>
					<Star size={16} fill={props.project.is_favorite ? 'currentColor' : 'none'} />
				</button>
			{/if}
			{#if !mask && features?.data?.task_attachments_enabled !== false && props.onprojectfiles && props.project.id && props.project.id > 0}
				<button
					class="ba-control ba-icon"
					aria-label={props.lang === 'zh-CN' ? '项目文件' : 'Project files'}
					title={props.lang === 'zh-CN' ? '项目文件' : 'Project files'}
					onclick={() => props.onprojectfiles?.(props.project.id!)}
				>
					<FolderOpen size={17} />
				</button>
			{/if}
		</div>
		{#if !mask}
			<div class="ba-tools">
				{#if props.onview}
					<ViewSelect
						project={props.project}
						view={props.view}
						lang={props.lang}
						onselect={props.onview}
						manage={props.onmanageviews}
					/>
				{/if}
				{#if board.index.loaded.size && !lanesWithMore.length && !board.focused && !board.filtered}
					<Profile {board} />
				{/if}
				<div class="ba-search">
					<Search size={15} />
					<input
						type="search"
						aria-label={t('search')}
						placeholder={t('search')}
						bind:value={board.filters.query}
					/>
				</div>
				<button
					class="ba-control ba-icon ba-mobile-search"
					aria-label={props.serverFilter
						? props.lang === 'zh-CN'
							? '搜索与筛选任务'
							: 'Search and filter tasks'
						: t('search')}
					aria-pressed={board.filtered}
					aria-haspopup="dialog"
					onclick={() => (board.tool = { kind: 'filter' })}
				>
					<Search size={17} />
				</button>
				<div class="ba-mode">
					<button
						class="ba-control"
						aria-pressed={!board.grouped}
						onclick={() => board.change({ mode: 'cards' })}
					>
						<Kanban size={15} />
						{t('cards')}
					</button>
					<button
						class="ba-control"
						aria-pressed={board.grouped}
						onclick={() => board.change({ mode: 'groups' })}
					>
						<GitBranch size={15} />
						{t('groups')}
					</button>
				</div>
				<button
					class="ba-control ba-filter"
					aria-pressed={board.filtered}
					aria-label={t('filter')}
					title={t('filter') + ' / ' + t('sort')}
					onclick={() => (board.tool = { kind: 'filter' })}
				>
					<ListFilter size={17} /><span>{t('filter')}</span>
				</button>
				<button
					class="ba-control ba-icon"
					bind:this={displayTrigger}
					aria-label={t('show')}
					title={t('show')}
					onclick={() => (board.tool = { kind: 'show' })}
				>
					<SlidersHorizontal size={17} />
				</button>
				<button
					class="ba-control ba-icon ba-mask"
					bind:this={privacyTrigger}
					aria-label={t('mask')}
					title={t('mask')}
					onclick={() => board.setMask(true)}
				>
					<EyeOff size={17} />
				</button>
				{#if addTo}
					<button
						class="ba-control ba-primary"
						aria-label={t('create')}
						title={t('create') + ' · Alt+N'}
						onclick={() => addTo && board.add(addTo)}
					>
						<Plus size={18} /><span>{t('create')}</span>
					</button>
				{:else if board.manual && props.oncreatebucket}
					<button
						class="ba-control ba-primary"
						aria-label={t('newLane')}
						title={t('newLane')}
						onclick={() => (board.tool = { kind: 'lane' })}
					>
						<Columns2PlusRight size={18} /><span>{t('newLane')}</span>
					</button>
				{/if}
			</div>
		{:else}
			<button class="ba-control ba-solid" onclick={restoreScreenshot}>
				<Eye size={16} />{t('unmask')}
			</button>
		{/if}
	</div>
	{#if !mask && (board.filtered || board.focused || favoriteError)}
		<div class="ba-banner">
			{#if board.focused}
				<Crosshair size={16} />
				<h2 tabindex="-1" bind:this={familyHeading}>
					<button class="ba-control ba-focus-open" onclick={openFamily} bind:this={familyOpener}>
						{board.focused.title}
					</button>
				</h2>
				<span>
					{props.lang === 'zh-CN'
						? `显示 ${board.matched} / ${loadedCards} 张已加载卡片`
						: `${board.matched} of ${loadedCards} loaded ${loadedCards === 1 ? 'card' : 'cards'} shown`}
				</span>
				{#if missing.length}
					<details>
						<summary>{t('notLoaded')} {missing.length}</summary>
						<ul>
							{#each missing.slice(0, 12) as id}
								<li>{board.index.known.get(id)?.title}</li>
							{/each}
						</ul>
					</details>
				{/if}
				{#if lanesWithMore.length && props.onloadmore}
					<button class="ba-control" aria-disabled={loadingAll} onclick={loadMore}>
						{loadingAll ? t('loading') : t('loadAll')}
					</button>
				{/if}
				<button class="ba-control" onclick={unfocus}><X size={15} /> {t('unfocus')}</button>
			{/if}
			{#if board.filtered}
				<span>{t('matching')} {board.matched}</span>
				<button class="ba-control" onclick={() => board.clearFilters()}>
					<X size={15} />{t('clear')}
				</button>
			{/if}
			{#if favoriteError}<span role="alert" class="ba-issue">{t(favoriteError)}</span>{/if}
		</div>
	{/if}

	{#if board.lanes.length}
		<div class="ba-layout">
			<div class="ba-switcher">
				<button
					class="ba-control ba-icon"
					aria-label={t('previousLane')}
					aria-disabled={position <= 0}
					onclick={() => go(position - 1)}
				>
					{#if rtl}<ChevronRight size={17} />{:else}<ChevronLeft size={17} />{/if}
				</button>
				<nav
					bind:this={rail}
					class="ba-rail"
					aria-label={t('chooseLane')}
					onpointerdown={pressStation}
					onpointercancel={pressStation}
					onpointerup={pressStation}
					onlostpointercapture={pressStation}
				>
					{#each board.lanes as lane, i (lane.id)}
						<button
							class={['ba-stop', { folded: board.folded.has(lane.id) }]}
							data-station={mask ? undefined : lane.id}
							aria-label={board.folded.has(lane.id)
								? t('unfoldLane') + ' ' + (i + 1) + ' · ' + lane.title
								: undefined}
							aria-current={position === i ? 'true' : undefined}
							onkeydown={(e) => stationKey(e, i)}
							onclick={() => go(i)}
						>
							<i aria-hidden="true"></i>
							<b>{String(i + 1).padStart(2, '0')}</b>
							<span>{mask ? t('lane') : lane.title}</span>
							{#if ledger && !mask && (board.account.counts || lane.limit || board.filtered || board.focused)}
								<small>{lane.count ?? lane.tasks?.length ?? 0}</small>
							{/if}
						</button>
					{/each}
				</nav>
				<button
					class="ba-control ba-icon"
					aria-label={t('nextLane')}
					aria-disabled={position >= board.lanes.length - 1}
					onclick={() => go(position + 1)}
				>
					{#if rtl}<ChevronLeft size={17} />{:else}<ChevronRight size={17} />{/if}
				</button>
				{#if addTo && board.manual && props.oncreatebucket}
					<button
						class="ba-control ba-icon new-lane"
						aria-label={t('newLane')}
						title={t('newLane')}
						onclick={() => (board.tool = { kind: 'lane' })}
					>
						<Columns2PlusRight size={17} />
					</button>
				{/if}
			</div>
			<div
				class={['ba-track', { landing: drag.landing }]}
				role="group"
				aria-label={t('columns')}
				data-track
				bind:this={track}
				onscroll={onScroll}
				onscrollend={waitForTrack}
				onpointerdown={startScrolling}
				onwheel={startScrolling}
			>
				{#each board.columns as column, order (column.lane.id)}
					{#if !ledger || column.lane.id === active?.id}
						<Column {board} {column} {order} {drag} />
					{/if}
				{/each}
			</div>
		</div>
	{:else}
		<div class="ba-empty">
			<Kanban size={38} />
			<strong>{t('noLane')}</strong>
			{#if props.oncreatebucket && board.manual}
				<button class="ba-control ba-primary" onclick={() => (board.tool = { kind: 'lane' })}>
					<Plus size={18} />{t('newLane')}
				</button>
			{/if}
		</div>
	{/if}

	{#if drag.moving && !mask}
		{#if drag.mark}
			<div
				class="ba-drop"
				style:width={drag.mark.width + 'px'}
				style:transform={'translate(' + drag.mark.x + 'px,' + drag.mark.y + 'px)'}
			></div>
		{/if}
		<div
			class="ba-preview"
			style:transform={'translate(' +
				Math.max(0, Math.min(drag.preview.x - 90, (root?.clientWidth ?? innerWidth) - 190)) +
				'px,' +
				(drag.preview.y + 13) +
				'px) rotate(1deg)'}
		>
			{drag.hint || drag.moving.task.title}
		</div>
	{/if}
	<div class="ba-status">
		<span role="status">{board.notice && !mask ? t(board.notice) : ''}</span>
		{#if board.undoCheckIn && !mask && props.selection === null}
			<button class="ba-control ba-undo" onclick={() => board.revertCheckIn()}>{t('undo')}</button>
		{/if}
	</div>
	{#if mask}
		<ScreenshotPreview lang={props.lang} kind={ledger ? 'list' : 'kanban'} dismiss={restoreScreenshot} />
	{:else if props.selection !== null}
		<Detail {board} shortcuts />
	{:else if board.tool}
		{#key board.tool}
			<ToolPanel {board} tool={board.tool} />
		{/key}
	{/if}
</section>
