<script lang="ts">
	import { localize } from '../i18n/messages.svelte'
	import { onDestroy, onMount, tick, untrack } from 'svelte'
	import { createQuery } from '@tanstack/svelte-query'
	import {
		ChevronLeft,
		ChevronRight,
		ChevronDown,
		ChevronUp,
		Plus,
		SlidersHorizontal,
		Settings2,
		CalendarRange,
		Crosshair,
		ListChecks,
	} from '@lucide/svelte'
	import { cloudValue, saveCloud, watchCloud } from '../core/cloudPreferences'
	import { zoneFor, localDate } from '../history/dates'
	import { direction } from '../i18n/locales'
	import { messages } from '../i18n/messages.svelte'
	import { calendarSegments, clampCalendarDate, type CalendarView, type CalendarSegment } from './calendar'
	import {
		labels,
		displayPreferences,
		views,
		options,
		link,
		period,
		fullDay,
		type Context,
		type Display,
		type DisplayPreferences,
		type Patch,
		type Slot,
	} from './model'
	import { adjacentDate, defaultView } from './position'
	import { windowQuery } from './service'
	import Agenda from './Agenda.svelte'
	import Dates from './Dates.svelte'
	import Timeline from './Timeline.svelte'
	import { TimelinePositions } from './timeline'
	import Create from './Create.svelte'
	import Modal from '../drive/Modal.svelte'
	import Inspect from './Inspect.svelte'
	import Issue from '../shell/Issue.svelte'
	import './navigation.css'
	let { session, nav, lang, projects }: Context = $props()
	const initial = defaultView()
	const preferencesKey = 'calendar.display'
	let saved = $state.raw(untrack(() => displayPreferences(cloudValue(session, preferencesKey))))
	let incoming = $state.raw<DisplayPreferences>()
	let editingTimeScale = $state(false)
	let mobile = $state(initial === 'agenda')
	let zh = $derived(lang === 'zh-CN')
	let zone = $derived(zoneFor(session.user.settings?.timezone))
	let week = $derived(session.user.settings?.week_start ?? 0)
	let now = $state(Date.now())
	let today = $derived(localDate(zone, now))
	let opts = $derived(options(nav.url.searchParams, today, initial, week, lang, saved))
	let timed = $derived(opts.view === 'week' || opts.view === 'day')
	let month = $derived(opts.view === 'month')
	let width = $state(0)
	let viewportHeight = $state(window.innerHeight)
	const positions = new TimelinePositions()
	let landscape = $derived(viewportHeight <= 500 && width >= 540 && width <= 1060)
	let minimal = $derived(landscape || mobile || (width && width <= 748))
	let narrow = $derived(width > 0 && width < 375)
	let showOptions = $state(false),
		advanced = $state(false),
		expanded = $state(false)
	let filterLayout = $derived(landscape ? 'dialog' : minimal ? 'panel' : 'toolbar')
	let previousFilterLayout: typeof filterLayout | undefined
	let filterFields = $state<HTMLElement>()
	let filterTrigger = $state<HTMLButtonElement>()
	let filterFrame = 0
	let filterFocus: { source: HTMLElement; field: string } | undefined
	onDestroy(() => cancelAnimationFrame(filterFrame))
	$effect.pre(() => {
		const next = filterLayout
		if (previousFilterLayout === next) return
		previousFilterLayout = next
		const source = document.activeElement
		const dialog = untrack(() => filterFields?.closest('dialog'))
		const field = untrack(() => {
			if (!(source instanceof HTMLElement)) return
			if (source.dataset.calendarFilter) return source.dataset.calendarFilter
			if (source === filterTrigger || dialog?.contains(source)) return 'trigger'
		})
		// Release native modality before detaching the dialog so the inline filter can receive focus.
		if (next !== 'dialog' && dialog?.open) dialog.close()
		// Width and height can change in separate notifications while a dialog is closing.
		if (field && source instanceof HTMLElement && (!filterFocus || field !== 'trigger'))
			filterFocus = { source, field }
		if (!filterFocus) return
		cancelAnimationFrame(filterFrame)
		filterFrame = requestAnimationFrame(() => {
			const pending = filterFocus
			filterFocus = undefined
			if (!pending) return
			const active = document.activeElement
			if (
				active !== pending.source &&
				active !== document.body &&
				active !== filterTrigger &&
				!filterFields?.closest('dialog')?.contains(active)
			)
				return
			const key = pending.field === 'trigger' && next === 'toolbar' ? 'project' : pending.field
			const control = filterFields?.querySelector<HTMLElement>('[data-calendar-filter="' + key + '"]')
			const target = control ?? filterTrigger
			if (!target?.getClientRects().length) return
			target.focus()
			// WebKit can defer focus eligibility for one frame when the modal leaves the top layer.
			if (dialog && document.activeElement === document.body)
				filterFrame = requestAnimationFrame(() => {
					if (next === filterLayout && target.isConnected && document.activeElement === document.body)
						target.focus()
				})
		})
	})

	type ReturnPoint = {
		trigger: HTMLButtonElement
		previous: Element | null
		scope: string
		scroll?: { viewport: HTMLElement; top: number }
	}
	let calendarScope = $derived(zone + '\0' + link(nav.url, { task: null }, opts))
	let day = $state('')
	let dayScope = $state('')
	let dayTrigger: ReturnPoint | undefined
	let selectedGroup = $state.raw<Set<string>>()
	function returnPoint(trigger: HTMLButtonElement): ReturnPoint {
		const viewport = trigger.closest<HTMLElement>('dialog[open] .inner')
		return {
			trigger,
			previous: document.activeElement,
			scope: calendarScope,
			scroll: viewport ? { viewport, top: viewport.scrollTop } : undefined,
		}
	}
	async function returnFocus(point?: ReturnPoint) {
		if (!point) return
		const owner = session
		await tick()
		const { trigger, previous, scope, scroll } = point
		const current = () =>
			owner === session &&
			!owner.signal.aborted &&
			!nav.current.task &&
			scope === calendarScope &&
			trigger.isConnected
		if (!current()) return
		const active = document.activeElement
		const dialog = trigger.closest('dialog[open]')
		// A resumed agenda can open with its close button focused.
		const resumed = scroll && dialog?.querySelector(':scope > header > button')
		if (
			active !== trigger &&
			active !== previous &&
			active !== document.body &&
			active !== dialog &&
			active !== resumed
		)
			return
		function restore() {
			trigger.focus({ preventScroll: true })
			if (scroll?.viewport.isConnected) scroll.viewport.scrollTop = scroll.top
		}
		restore()
		// WebKit can leave the page inert until the next frame after a modal closes.
		// Only retry a missed focus, never take it back from another control.
		if (document.activeElement === document.body)
			requestAnimationFrame(() => {
				if (document.activeElement === document.body && current()) restore()
			})
	}
	function showDay(date: string, group?: CalendarSegment[], trigger?: HTMLButtonElement) {
		if (trigger) dayTrigger = returnPoint(trigger)
		day = date
		dayScope = calendarScope
		selectedGroup = group ? new Set(group.map((g) => g.id)) : undefined
	}
	function closeDay(restore = true) {
		const point = dayTrigger
		day = ''
		selectedGroup = undefined
		dayTrigger = undefined
		if (restore) void returnFocus(point)
	}
	let draft = $state.raw<Slot>()
	let scheduleTrigger: HTMLElement | undefined
	$effect(() => {
		const next = incoming
		if (!next || draft || day || nav.current.task || editingTimeScale) return
		if (!session.signal.aborted) saved = next
		incoming = undefined
	})
	let inspectTrigger: ReturnPoint | undefined
	let content = $state<HTMLElement>()
	let heading = $state<HTMLHeadingElement>()
	let clearFilter = $state<HTMLButtonElement>()
	let keyboardDate = $state.raw<{ date: string; href: string; source: HTMLButtonElement }>()
	let known = $derived(projects.filter((p) => p.id && p.id > 0 && !p.is_archived))
	let unknown = $derived(opts.project && !known.some((p) => p.id === opts.project))
	const request = createQuery(() => ({ ...windowQuery(session, opts, zone), enabled: !unknown }))
	// The query observer can update as the selected heading changes. Keep
	// events and slots stable for as long as it returns the same window.
	let result = $derived(unknown || request.isError ? undefined : request.data)
	let dayAvailable = $derived(dayScope === calendarScope && !!result)
	$effect.pre(() => {
		if (!day || dayAvailable) return
		const active = document.activeElement
		const agenda = document
			.querySelector('dialog[open] [data-agenda-date="' + CSS.escape(day) + '"]')
			?.closest('dialog')
		const wasFocused = agenda && (agenda.contains(active) || active === document.body)
		const owner = session
		const scope = calendarScope
		closeDay(false)
		if (!wasFocused) return
		void tick().then(() => {
			const focused = document.activeElement
			if (owner !== session || owner.signal.aborted || scope !== calendarScope || day || nav.current.task)
				return
			if (focused === document.body || focused === active)
				(clearFilter ?? content?.querySelector<HTMLButtonElement>('.stage button') ?? heading)?.focus({
					preventScroll: true,
				})
		})
	})
	$effect(() => {
		const target = keyboardDate
		if (!target) return
		if (target.href !== nav.url.href || request.isError || unknown || opts.selected !== target.date) {
			keyboardDate = undefined
			return
		}
		if (!result || !content) return
		const focused = document.activeElement
		if (focused === target.source || focused === document.body)
			content.querySelector<HTMLButtonElement>('[data-day="' + target.date + '"]')?.focus()
		keyboardDate = undefined
	})
	let important = $derived(opts.important)
	let items = $derived(result?.items ?? [])
	let records = $derived(important ? items.filter((t) => (t.priority ?? 0) >= 3) : items)
	let segments = $derived(calendarSegments(records, result?.days ?? []))
	let count = $derived(
		new Set([...segments.values()].flatMap((events) => events.map((event) => event.taskId))).size,
	)
	let extra = $derived(Number(!!opts.project) + Number(!opts.hideDone) + Number(opts.important))
	let rtl = $derived(direction(messages.active) === 'rtl')
	let Previous = $derived(rtl ? ChevronRight : ChevronLeft)
	let Next = $derived(rtl ? ChevronLeft : ChevronRight)
	function selectTask(id: number) {
		nav.select(id, false, {
			date: opts.date,
			view: opts.view,
		})
	}
	let display = $derived<Display>({
		lang,
		rtl,
		zone,
		today,
		selected: opts.selected,
		lunar: opts.lunar,
		compact: opts.compact,
		segments,
		choose,
		inspect: (id, trigger) => {
			const point = trigger ? returnPoint(trigger) : undefined
			selectTask(id)
			if (nav.current.task === id) inspectTrigger = point
		},
		create: (slot) => {
			closeDay(false)
			const focused = document.activeElement
			scheduleTrigger = focused instanceof HTMLElement && focused !== document.body ? focused : undefined
			draft = { ...slot }
		},
	})
	$effect(() => {
		if (nav.current.task || !inspectTrigger) return
		const point = inspectTrigger
		inspectTrigger = undefined
		void returnFocus(point)
	})
	async function closeSchedule() {
		const trigger = scheduleTrigger
		draft = undefined
		scheduleTrigger = undefined
		await tick()
		if (!draft && !nav.current.task && trigger?.isConnected) trigger.focus({ preventScroll: true })
	}
	let groupDisplay = $derived(
		selectedGroup && day
			? {
					...display,
					segments: new Map([
						[day, (segments.get(day) ?? []).filter((event) => selectedGroup!.has(event.id))],
					]),
				}
			: display,
	)
	let current = $derived(period(opts, lang))
	let currentParts = $derived(zh ? (current.match(/.+?(?:年|日–|$)/gu) ?? [current]) : [])
	let dayCount = $derived(segments.get(opts.selected)?.length ?? 0)
	let focusNow = $state(0)
	function todayView() {
		now = Date.now()
		jump(today)
		if (timed) focusNow++
	}
	function selectView(selected: string) {
		if (selected === '3' || selected === '14' || selected === 'week') {
			const days = selected === 'week' ? 7 : selected === '3' ? 3 : 14
			patch({ view: 'week', days, date: opts.selected, selected: null }, { view: 'week', days })
			expanded = advanced = false
		} else view(selected as CalendarView)
	}
	onMount(() => {
		const stop = watchCloud(session, preferencesKey, (value) => (incoming = displayPreferences(value)))
		const media = matchMedia('(max-width:768px)')
		const resize = () => (mobile = media.matches)
		media.addEventListener('change', resize)
		const timer = setInterval(() => (now = Date.now()), 30000)
		return () => {
			stop()
			media.removeEventListener('change', resize)
			clearInterval(timer)
		}
	})
	function patch(change: Patch, preference?: DisplayPreferences) {
		if (session.signal.aborted) return
		const from = nav.url.href
		const to = link(nav.url, change, opts)
		nav.go(to, true)
		// A refused navigation must not alter a display choice remotely.
		if (!preference || (new URL(to, from).href !== from && nav.url.href === from)) return
		saved = { ...saved, ...preference }
		saveCloud(session, preferencesKey, preference)
	}
	function view(value: CalendarView) {
		patch({ date: opts.selected, view: value, selected: null }, { view: value })
		expanded = false
		advanced = false
	}
	function jump(date: string) {
		const next = clampCalendarDate(date)
		if (next) patch({ date: next, selected: null })
	}
	function shift(direction: -1 | 1) {
		jump(adjacentDate(opts, direction))
	}
	async function choose(date: string, keyboardSource?: HTMLButtonElement) {
		const next = clampCalendarDate(date)
		if (!next) return
		if (opts.range.dates.includes(next) && (!month || next.slice(0, 7) === opts.date.slice(0, 7)))
			patch({ selected: next })
		else jump(next)
		if (keyboardSource) keyboardDate = { date: next, href: nav.url.href, source: keyboardSource }
		if (opts.view === 'agenda') {
			await tick()
			content
				?.querySelector<HTMLElement>('[data-agenda-date="' + next + '"]')
				?.scrollIntoView({ block: 'nearest' })
		}
	}
	const visible = (d: string) => d && clampCalendarDate(d)
	function applyZoom(value: number) {
		if (!Number.isFinite(value)) return
		const zoom = Math.min(250, Math.max(25, value))
		patch({ zoom }, { zoom })
	}
	function keyboard(e: KeyboardEvent) {
		if (
			e.ctrlKey ||
			e.altKey ||
			e.metaKey ||
			e.shiftKey ||
			e.defaultPrevented ||
			nav.current.task ||
			draft ||
			day ||
			showOptions
		)
			return
		if ((e.target as HTMLElement)?.closest('input,textarea,select,dialog,[contenteditable]')) return
		const actions: Record<string, () => void> = {
			t: todayView,
			m: () => view('month'),
			w: () => view('week'),
			d: () => view('day'),
			a: () => view('agenda'),
			n: () => display.create({ date: opts.selected }),
			'[': () => shift(-1),
			']': () => shift(1),
		}
		if (Object.hasOwn(actions, e.key)) {
			e.preventDefault()
			actions[e.key]()
		}
	}
</script>

<svelte:window onkeydown={keyboard} bind:innerHeight={viewportHeight} />
{#snippet daySummary()}
	<button
		class="action summary"
		title={opts.selected}
		aria-label={minimal ? (zh ? '当天安排' : 'Day agenda') : undefined}
		onclick={(e) => showDay(opts.selected, undefined, e.currentTarget)}
	>
		<CalendarRange size={15} />
		<span>{zh ? '当天安排' : 'Day agenda'}</span>
		{#if !minimal}
			· {opts.selected} <b class="digits">{dayCount}</b>{/if}
	</button>
{/snippet}
{#snippet newEvent()}
	<button class="action new" onclick={() => display.create({ date: opts.selected })}>
		<Plus size={17} />{zh ? '新建安排' : 'Schedule'}
	</button>
{/snippet}
{#snippet filters()}
	<select
		data-calendar-filter="project"
		disabled={!!draft}
		aria-label={zh ? '按项目筛选' : 'Filter project'}
		value={opts.project ?? 0}
		onchange={(e) => patch({ project: Number(e.currentTarget.value) || null })}
	>
		<option value={0}>{zh ? '全部可访问项目' : 'All projects'}</option>
		{#if unknown}<option value={opts.project}>{zh ? '项目不可用' : 'Unavailable project'}</option>{/if}
		{#each known as p}<option value={p.id}>{p.title}</option>{/each}
	</select>
	<label>
		<input
			type="checkbox"
			data-calendar-filter="done"
			checked={opts.hideDone}
			onchange={(e) =>
				patch({ done: e.currentTarget.checked ? null : 'all' }, { hideDone: e.currentTarget.checked })}
		/>{zh ? '隐藏已完成' : 'Hide done'}
	</label>
	<label>
		<input
			type="checkbox"
			data-calendar-filter="important"
			checked={opts.important}
			onchange={(e) =>
				patch({ important: e.currentTarget.checked ? 1 : null }, { important: e.currentTarget.checked })}
		/>{zh ? '高优先级' : 'High priority'}
	</label>
{/snippet}
{#snippet displayButton()}
	<button
		class="icon-key"
		aria-label={zh ? '显示设置' : 'Display settings'}
		title={zh ? '显示设置' : 'Display settings'}
		onclick={() => (showOptions = true)}
	>
		<Settings2 size={18} />
	</button>
{/snippet}
<section
	class={['calendar-screen', { landscape }]}
	data-calendar-default={initial}
	aria-label={zh ? '日历' : 'Calendar'}
	bind:clientWidth={width}
>
	<header class="cal-controls">
		<div class="top">
			<div class="period">
				<h1 tabindex="-1" bind:this={heading}>
					{#if zh}{#each currentParts as part}<span>{part}</span>{/each}{:else}{current}{/if}
				</h1>
				<p title={zone}>
					{zone}
					<span>
						· {result
							? count + ' ' + (zh ? '个任务' : count === 1 ? 'task' : 'tasks')
							: zh
								? '日历'
								: 'Calendar'}
					</span>
				</p>
			</div>
			{#if minimal}
				<select
					aria-label={zh ? '视图' : 'View'}
					value={opts.view === 'week' && opts.days !== 7 ? String(opts.days) : opts.view}
					onchange={(e) => selectView(e.currentTarget.value)}
				>
					<option value="agenda">{zh ? '议程' : 'Agenda'}</option>
					<option value="day">{zh ? '日' : 'Day'}</option>
					<option value="3">{zh ? '三日' : '3 days'}</option>
					<option value="week">{zh ? '周' : 'Week'}</option>
					<option value="14">{zh ? '两周' : '2 weeks'}</option>
					<option value="month">{zh ? '月' : 'Month'}</option>
				</select>
				{#if narrow}{@render displayButton()}{/if}
			{:else}
				<div class="switches">
					{#each views as v}
						<button class="action" aria-pressed={opts.view === v} onclick={() => view(v)}>
							{labels[v][zh ? 0 : 1]}
						</button>
					{/each}
				</div>
				<button class="action" onclick={() => nav.go('/tasks/by/upcoming')}>
					<ListChecks size={17} />{zh ? '近期' : 'Upcoming'}
				</button>
				{@render newEvent()}
			{/if}
		</div>
		<div class="second">
			<div class="steps">
				<button class="icon-key" aria-label={zh ? '上一段' : 'Previous period'} onclick={() => shift(-1)}>
					<Previous size={17} />
				</button>
				{#if !minimal}<button class="action" onclick={todayView}>
						<Crosshair size={15} />{zh ? '今天' : 'Today'}
					</button>{/if}
				<button class="icon-key" aria-label={zh ? '下一段' : 'Next period'} onclick={() => shift(1)}>
					<Next size={17} />
				</button>
				<input
					type="date"
					min="1971-01-01"
					max="9997-12-31"
					aria-label={zh ? '跳转日期' : 'Go to date'}
					value={opts.selected}
					onchange={(e) => jump(e.currentTarget.value)}
				/>
			</div>
			{#if minimal}
				<button
					bind:this={filterTrigger}
					class="icon-key filter"
					aria-label={zh ? '筛选' : 'Filters'}
					aria-expanded={advanced}
					onclick={() => (advanced = !advanced)}
				>
					<SlidersHorizontal size={17} />{#if extra}<b>{extra}</b>{/if}
				</button>
			{:else}
				<div class="filters" bind:this={filterFields}>{@render filters()}</div>
				{#if timed}<div class="zoom">
						<button
							class="icon-key"
							aria-label={zh ? '缩小' : 'Zoom out'}
							disabled={opts.zoom <= 25}
							onclick={() => applyZoom(opts.zoom - 25)}
						>
							−
						</button>
						<input
							type="range"
							min="25"
							max="250"
							step="1"
							value={opts.zoom}
							aria-label={zh ? '时间轴缩放' : 'Time scale'}
							aria-valuetext={opts.zoom + '%'}
							oninput={(e) => applyZoom(Number(e.currentTarget.value))}
							onpointerdown={() => (editingTimeScale = true)}
							onpointerup={() => (editingTimeScale = false)}
							onpointercancel={() => (editingTimeScale = false)}
							onblur={() => (editingTimeScale = false)}
						/>
						<button
							class="digits reset"
							aria-label={zh ? '恢复 100%' : 'Reset to 100%'}
							title={zh ? '恢复 100%' : 'Reset to 100%'}
							onclick={() => applyZoom(100)}
						>
							{Math.round(opts.zoom)}%
						</button><button
							class="icon-key"
							aria-label={zh ? '放大' : 'Zoom in'}
							disabled={opts.zoom >= 250}
							onclick={() => applyZoom(opts.zoom + 25)}
						>
							+
						</button>
					</div>{/if}
			{/if}
			{#if !narrow}{@render displayButton()}{/if}
		</div>
		{#if advanced && minimal && !landscape}<div class="filters collapsible" bind:this={filterFields}>
				{@render filters()}
			</div>{/if}
		{#if request.isFetching}<div
				class="saving"
				role="status"
				aria-label={zh ? '正在加载日历' : 'Loading calendar'}
			></div>{/if}
	</header>
	<div class={['calendar-content', { timed, month, agenda: opts.view === 'agenda' }]} bind:this={content}>
		{#if unknown}
			<div class="stage">
				<p>{zh ? '该项目不可访问或已归档。' : 'Project unavailable or archived.'}</p>
				<button class="action solid" onclick={() => patch({ project: null })} bind:this={clearFilter}>
					{zh ? '清除筛选' : 'Clear filter'}
				</button>
			</div>
		{:else if !result && request.isPaused}
			<div class="stage">
				<p role="status">{zh ? '等待网络连接…' : 'Waiting for a connection…'}</p>
			</div>
		{:else if request.isError}
			<Issue error={request.error} {lang} retry={() => request.refetch()} />
		{:else if !result}
			<div class="stage">
				<div class="tape"></div>
				<p role="status">{zh ? '正在读取日程…' : 'Loading schedule…'}</p>
			</div>
		{:else if timed}
			<Timeline
				{display}
				{positions}
				{focusNow}
				filtered={!!opts.project}
				{landscape}
				days={result.days}
				zoom={opts.zoom}
				{now}
				at={opts.at}
				show={showDay}
			/>
			{#if !minimal}<div class="caption">
					{@render daySummary()}
					<span>
						{zh
							? '点击空白处新建，拖动选择时段。短安排适当放大，标注保留真实时间。'
							: 'Click a free slot or drag a range. Short events keep their exact time labels.'}
					</span>
				</div>{/if}
		{:else if month}
			<div class="overview">
				<div class="chart">
					<Dates {display} {week} {landscape} month={opts.date} fold={opts.fold} compact={opts.compact} />
					<button
						class="action unfold"
						aria-expanded={!opts.fold}
						onclick={() => patch({ fold: opts.fold ? null : 'week' }, { fold: !opts.fold })}
					>
						{#if opts.fold}<ChevronDown size={16} />{zh ? '展开整月' : 'Show month'}{:else}<ChevronUp
								size={16}
							/>{zh ? '折为一周' : 'Show week'}{/if}
					</button>
				</div>
				<aside><Agenda {display} dates={[opts.selected]} single /></aside>
			</div>
		{:else}
			<div class={['date-strip', { expanded }]}>
				<Dates {display} {week} {landscape} month={opts.selected} fold={!expanded} mini />
				<button
					class="action unfold"
					aria-expanded={expanded}
					onclick={() => (expanded = !expanded)}
					aria-label={expanded ? (zh ? '折为一周' : 'Show week') : zh ? '展开选日' : 'Pick date'}
				>
					{#if expanded}<ChevronUp size={16} /><span>{zh ? '折为一周' : 'Show week'}</span>{:else}<ChevronDown
							size={16}
						/><span>{zh ? '展开选日' : 'Pick date'}</span>{/if}
				</button>
			</div>
			<div class="agenda-list"><Agenda {display} dates={opts.range.dates} /></div>
		{/if}
	</div>
	{#if minimal}<footer class="mobile">
			{#if (timed || month) && result && !unknown}{@render daySummary()}{/if}
			<button class="action" onclick={todayView}>{zh ? '今天' : 'Today'}</button>
			<button
				class="icon-key"
				aria-label={zh ? '近期' : 'Upcoming'}
				onclick={() => nav.go('/tasks/by/upcoming')}
			>
				<ListChecks size={17} />
			</button>
			{@render newEvent()}
		</footer>{/if}
</section>
{#if landscape && advanced}
	<Modal {lang} title={zh ? '筛选' : 'Filters'} kicker="CAL / FILTER" close={() => (advanced = false)}>
		<div class="landscape-filters" bind:this={filterFields}>{@render filters()}</div>
		{#snippet footer()}<button class="action solid" onclick={() => (advanced = false)}>
				{zh ? '完成' : 'Done'}
			</button>{/snippet}
	</Modal>
{/if}
{#if showOptions}
	<Modal
		{lang}
		title={zh ? '显示设置' : 'Display settings'}
		kicker="CAL / DISPLAY"
		close={() => (showOptions = false)}
	>
		<div class="options">
			<label class="check">
				<input
					type="checkbox"
					checked={opts.lunar}
					onchange={(e) =>
						patch({ lunar: e.currentTarget.checked ? 1 : 0 }, { lunar: e.currentTarget.checked })}
				/>{zh ? '显示农历日期' : 'Show lunar dates'}
			</label>
			<label class="check">
				<input
					type="checkbox"
					checked={opts.compact}
					onchange={(e) =>
						patch(
							{ density: e.currentTarget.checked ? 'compact' : null },
							{ compact: e.currentTarget.checked },
						)}
				/>{zh ? '紧凑排版' : 'Compact layout'}
			</label>
			{#if opts.view === 'week'}
				<label class="field">
					{zh ? '时间轴天数' : 'Timeline days'}<select
						value={opts.days}
						onchange={(e) => {
							const value = Number(e.currentTarget.value)
							const days = value === 3 || value === 14 ? value : 7
							patch({ days, date: opts.selected, selected: null }, { days })
						}}
					>
						{#each [3, 7, 14] as d}<option value={d}>{d} {zh ? '天' : 'days'}</option>{/each}
					</select>
				</label>
			{/if}
			{#if timed}
				<label class="field">
					{zh ? '时间轴缩放' : 'Time scale'} · {opts.zoom}%<input
						type="range"
						min="25"
						max="250"
						step="5"
						value={opts.zoom}
						oninput={(e) => applyZoom(Number(e.currentTarget.value))}
						onpointerdown={() => (editingTimeScale = true)}
						onpointerup={() => (editingTimeScale = false)}
						onpointercancel={() => (editingTimeScale = false)}
						onblur={() => (editingTimeScale = false)}
					/>
				</label>
				<button class="action frame" onclick={() => applyZoom(100)}>
					{zh ? '恢复 100%' : 'Reset to 100%'}
				</button>
			{/if}
			<p class="hint">
				{localize('preferenceSync.calendar', zh
					? '显示偏好随账号同步。当前链接仍保留已选的时间和筛选条件。按 T 回到今天，M、W、D、A 切换视图，N 新建。'
					: 'Display preferences sync with your account. This link retains selected dates and filters. T jumps to today, M/W/D/A switch views, N schedules an event.')}
			</p>
		</div>
		{#snippet footer()}<button class="action solid" onclick={() => (showOptions = false)}>
				{zh ? '完成' : 'Done'}
			</button>{/snippet}
	</Modal>
{/if}
{#if visible(day) && dayAvailable}
	<!-- Keep the expanded list mounted while the task owns the native dialog. -->
	<Modal
		{lang}
		title={fullDay(day, lang)}
		kicker={'CAL / ' + zone}
		close={() => closeDay()}
		suspended={!!nav.current.task}
	>
		<Agenda display={groupDisplay} dates={[day]} single />
		{#snippet footer()}
			{#if selectedGroup}<button class="action frame" onclick={() => showDay(day)}>
					{zh ? '查看当天全部安排' : 'Show full day'}
				</button>{/if}
		{/snippet}
	</Modal>
{/if}
{#if draft}
	<Create
		{nav}
		{session}
		{lang}
		{projects}
		{zone}
		project={opts.project}
		slot={draft}
		onclose={closeSchedule}
		onopen={selectTask}
	/>
{/if}
{#if nav.current.task}<Inspect {session} {lang} {projects} {nav} />{/if}

<style>
	.calendar-content.month,
	.calendar-content.agenda {
		padding: clamp(8px, 1.3cqw, 20px);
	}
	.calendar-content.agenda {
		display: block;
	}
	@container (max-width: 700px) {
		.calendar-screen:not(.landscape) .calendar-content.agenda:has(.date-strip) {
			padding-block-start: 0;
		}
		.calendar-screen:not(.landscape) .date-strip {
			padding-block-start: clamp(8px, 1.3cqw, 20px);
		}
	}
	@container (min-width:378px) {
		.calendar-screen:not(.landscape) .date-strip:not(.expanded) {
			display: grid;
			grid-template-columns: minmax(0, 1fr) auto;
			gap: 4px;
			margin-bottom: 8px;
		}
		.date-strip:not(.expanded) .unfold {
			border: 1px solid var(--line);
			background: var(--surface);
		}
		.date-strip:not(.expanded) .unfold:hover {
			background: var(--dim);
		}
	}
	@container (min-width:378px) and (max-width:780px) {
		.calendar-screen:not(.landscape) .date-strip:not(.expanded) .unfold {
			padding-inline: 2px;
			width: 44px;
		}
		.calendar-screen:not(.landscape) .date-strip:not(.expanded) .unfold span {
			display: none;
		}
	}
	.caption {
		display: flex;
		align-items: center;
		justify-content: space-between;
		font-size: 0.76rem;
		color: var(--muted);
	}
	.caption button {
		font-size: 0.77rem;
		min-height: 32px;
	}
	.overview {
		display: grid;
		grid-template-columns: minmax(0, 1fr) clamp(18rem, 26cqw, 26rem);
		gap: 14px;
		min-height: 0;
	}
	.overview .chart {
		min-width: 0;
	}
	aside {
		min-width: 0;
		overscroll-behavior: contain;
	}
	.unfold {
		width: 100%;
		font-size: 0.8rem;
		color: var(--muted);
		gap: 4px;
	}
	.mobile {
		display: flex;
		align-items: center;
		gap: 6px;
		min-height: 54px;
		padding: 4px 10px max(4px, env(safe-area-inset-bottom));
		border-top: 1px solid var(--line);
		background: var(--surface);
	}
	.mobile button {
		min-height: 44px;
	}
	.summary b {
		background: var(--ink);
		color: var(--surface);
		padding: 3px 6px;
	}
	.mobile .new {
		min-width: 7rem;
		margin-left: auto;
	}
	.landscape .mobile {
		min-height: 46px;
		padding-block: 1px max(1px, env(safe-area-inset-bottom));
	}
	.mobile .summary {
		font-size: 0.8125rem;
		margin-right: auto;
	}
	@container (max-width: 410px) {
		.mobile {
			gap: 1px;
			padding-inline: 5px;
		}
		.mobile .action {
			min-width: 44px;
			padding-inline: 6px;
			gap: 4px;
			font-size: 0.81rem;
		}
	}
	@container (max-width: 21rem) {
		.mobile .summary :global(svg) {
			display: none;
		}
		.mobile .action {
			font-size: max(13px, 0.65rem);
			min-width: 0;
			padding-inline: 3px;
		}
	}
	@container (max-width:18rem) {
		.mobile .summary :global(svg) {
			display: block;
		}
		.mobile .summary span {
			display: none;
		}
		.mobile .action {
			min-width: 44px;
		}
		.mobile .new {
			font-size: 0.64rem;
		}
		.filter b {
			font-size: 0.5rem;
			line-height: 0.7rem;
			min-width: 0.7rem;
		}
	}
	.landscape-filters {
		display: grid;
		grid-template-columns: repeat(2, minmax(0, 1fr));
		gap: 6px 12px;
	}
	.landscape-filters select {
		grid-column: 1 / -1;
		width: 100%;
		min-width: 0;
		min-height: 44px;
	}
	.landscape-filters label {
		display: flex;
		gap: 8px;
		align-items: center;
		min-height: 44px;
	}
	.landscape-filters input {
		width: 18px;
		height: 18px;
	}
	.landscape .calendar-content.month,
	.landscape .calendar-content.agenda {
		padding-block: 4px;
	}
	.landscape .overview,
	.landscape .calendar-content.agenda:has(.date-strip) {
		display: grid;
		grid-template-columns: minmax(310px, 46%) minmax(0, 1fr);
		grid-template-rows: minmax(0, 1fr);
		gap: 8px;
	}
	.landscape .overview {
		height: 100%;
	}
	.landscape .overview aside,
	.landscape .chart,
	.landscape .date-strip,
	.landscape .agenda-list {
		position: static;
		max-height: none;
		overflow: auto;
		overscroll-behavior: contain;
	}
	@media (max-height: 360px) {
		@container calendar (max-width: 32rem) {
			.landscape .calendar-content.agenda:has(.date-strip) {
				display: block;
			}
			.landscape .calendar-content.agenda .date-strip {
				margin-block-end: 8px;
			}
			.landscape .calendar-content.agenda .date-strip:not(.expanded) {
				display: grid;
				grid-template-columns: minmax(0, 1fr) 44px;
				gap: 4px;
			}
			.landscape .calendar-content.agenda .date-strip:not(.expanded) .unfold span {
				display: none;
			}
			.landscape .calendar-content.agenda :is(.date-strip, .agenda-list) {
				overflow: visible;
				overscroll-behavior: auto;
			}
		}
	}
	.filter {
		position: relative;
	}
	.filter b {
		position: absolute;
		top: 3px;
		right: 3px;
		background: var(--accent);
		color: var(--hot);
		font-size: 0.7rem;
		line-height: 1rem;
		min-width: 1rem;
	}
	.options {
		display: grid;
		gap: 12px;
	}
	.options input[type='range'] {
		padding: 0;
	}
	@container (max-width:940px) {
		.overview {
			grid-template-columns: minmax(0, 1fr);
			gap: 6px;
		}
	}
	@container (min-width:941px) {
		.overview aside {
			position: sticky;
			align-self: start;
			top: 0;
			max-height: calc(100dvh - 190px);
			overflow: auto;
		}
	}
</style>
