<script lang="ts">
	import { cloudValue, saveCloud, watchCloud } from '../core/cloudPreferences'
	import { onNextPeriod } from '../tasks/periods'
	import { onMount, tick, untrack } from 'svelte'
	import { createQuery } from '@tanstack/svelte-query'
	import {
		ArrowUpRight,
		CalendarRange,
		ChevronLeft,
		ChevronRight,
		Check,
		Plus,
		X,
		MessageSquare,
		Repeat,
	} from '@lucide/svelte'
	import type { Task } from '@sdk/types.gen'
	import { zoneFor, localDate } from '../history/dates'
	import { safeColor } from '../board/cards'
	import { boardSource } from '../core/projects'
	import { Failure } from '../core/session'
	import { boardView } from '../core/navigation.svelte'
	import {
		criteria,
		grouped,
		presets,
		time,
		upcoming,
		upcomingPreferences,
		type UpcomingPreferences,
	} from './upcoming'
	import { addCalendarDays, calendarDateAt, calendarDateLabel, calendarTimeLabel } from './calendar'
	import { link, fullDay, periodLabel, type Context, type Patch } from './model'
	import Inspect from './Inspect.svelte'
	import Modal from '../drive/Modal.svelte'
	import Issue from '../shell/Issue.svelte'
	import './navigation.css'
	let { nav, session, projects, lang }: Context = $props()
	let zh = $derived(lang === 'zh-CN')
	let zone = $derived(zoneFor(session.user.settings?.timezone))
	let week = $derived(session.user.settings?.week_start ?? 0)
	let now = $state(Date.now())
	let today = $derived(localDate(zone, now))
	const cloudKey = 'calendar.upcoming'
	let saved = $state.raw(untrack(() => upcomingPreferences(cloudValue(session, cloudKey))))
	let incoming = $state.raw<UpcomingPreferences>()
	let options = $derived(criteria(nav.url.searchParams, now, zone, week, saved))
	const request = createQuery(() => upcoming(session, options))
	let items = $derived(request.data?.items ?? [])
	let groups = $derived(grouped(items, zone, today))
	let pages = $derived(Math.max(1, request.data?.total_pages ?? 0))
	let projectMap = $derived(new Map(projects.map((p) => [p.id, p])))
	let picking = $state(false),
		first = $state(''),
		last = $state('')
	let notice = $state('')
	let body = $state<HTMLElement>()
	let pending = $state<number>()
	$effect(() => {
		const next = incoming
		if (!next || picking || pending || nav.current.task) return
		if (!session.signal.aborted) saved = next
		incoming = undefined
	})
	let nextDay = $derived(addCalendarDays(today, 1))
	let ready = $derived(!request.isFetching && !request.isError && options.valid)
	const readable = (date?: string) => calendarDateAt(date, zone)
	const displayTo = $derived(options.to ? calendarDateAt(new Date(Date.parse(options.to) - 1), zone) : '')
	const displayFrom = $derived(readable(options.from))
	const dateRange = $derived(
		displayFrom && displayTo && options.valid
			? periodLabel(displayFrom, displayTo, lang)
			: zh
				? '选择起止日期'
				: 'Choose dates',
	)
	const heading = (key: string) =>
		key === '!'
			? zh
				? '已逾期'
				: 'Overdue'
			: key === 'none'
				? zh
					? '没有截止日期'
					: 'No deadline'
				: key === today
					? zh
						? '今天'
						: 'Today'
					: key === nextDay
						? zh
							? '明天'
							: 'Tomorrow'
						: calendarDateLabel(key, lang, { weekday: 'long' })
	function openDay(date: string, first?: string) {
		const at = calendarTimeLabel(first, zone, lang)
		const params = new URLSearchParams({ date, view: 'day' })
		if (at) params.set('at', at)
		nav.go('/calendar?' + params)
	}
	function change(patch: Patch, preference?: UpcomingPreferences) {
		if (session.signal.aborted) return
		const from = nav.url.href
		const to = link(nav.url, { page: null, ...patch })
		nav.go(to, true)
		if (new URL(to, from).href !== from && nav.url.href === from) return
		if (preference) {
			saved = { ...saved, ...preference }
			saveCloud(session, cloudKey, preference)
		}
		if (body) body.scrollTop = 0
	}
	function custom() {
		first = readable(options.from) || today
		last = displayTo || today
		picking = true
	}
	function select(value: string) {
		const pair = presets.find((v) => v[0] === value)
		if (pair) change({ from: pair[3], to: pair[4] }, { preset: pair[0] })
		else custom()
	}
	function apply() {
		if (!first || !last || last < first) return
		const after = addCalendarDays(last, 1)
		if (!time(first, now, zone, week) || !time(after, now, zone, week)) return
		change({ from: first, to: after })
		picking = false
	}
	function can(task: Task) {
		const p = projectMap.get(task.project_id)
		return p && !p.is_archived && (p.max_permission ?? 0) >= 1 && p.views?.length && !task.routine?.enabled
	}
	async function finish(task: Task) {
		if (!can(task) || pending || !ready || !task.id) return
		const id = task.id
		const location = nav.url.href
		pending = id
		notice = ''
		try {
			const p = projectMap.get(task.project_id)!
			await boardSource(session, p, boardView(p) ?? p.views![0]).actions.onupdate(task, { done: true })
		} catch (error) {
			if (session.signal.aborted || nav.url.href !== location) return
			const status = error instanceof Failure ? error.status : 0
			if (!status || status === 408 || status >= 500 || [403, 404, 409, 412].includes(status)) {
				void session.cache.invalidateQueries({ queryKey: ['upcoming'], refetchType: 'none' })
				const result = await request.refetch({ cancelRefetch: false })
				if (session.signal.aborted || nav.url.href !== location || !result.isSuccess) return
				const current = result.data?.items?.find((item) => item.id === id)
				if (!current || current.done_at !== task.done_at || current.due_date !== task.due_date) return
			}
			notice = zh
				? '任务仍在待办列表。请核对后重试。'
				: 'The task is still pending. Check it before retrying.'
		} finally {
			pending = undefined
		}
	}
	async function keyboard(e: KeyboardEvent, id?: number) {
		if (e.ctrlKey || e.altKey || e.metaKey || !body || nav.current.task || picking) return
		const rows = [...body.querySelectorAll<HTMLButtonElement>('[data-upcoming]')]
		const i = rows.findIndex((r) => r.dataset.upcoming === String(id))
		if (i < 0) return
		if (e.key === 'j' || e.key === 'ArrowDown' || e.key === 'k' || e.key === 'ArrowUp') {
			e.preventDefault()
			rows[
				Math.min(rows.length - 1, Math.max(0, i + (e.key === 'j' || e.key === 'ArrowDown' ? 1 : -1)))
			]?.focus()
		} else if (e.key === 'x') {
			const task = items.find((t) => t.id === id)
			if (!task) return
			e.preventDefault()
			await finish(task)
			await tick()
			const remaining = body.querySelectorAll<HTMLButtonElement>('[data-upcoming]')
			remaining[Math.min(i, remaining.length - 1)]?.focus()
		}
	}
	$effect(() => {
		if (ready && request.data && options.page > pages) change({ page: pages })
	})
	onMount(() => {
		const stop = watchCloud(session, cloudKey, (value) => (incoming = upcomingPreferences(value)))
		const timer = setInterval(() => (now = Date.now()), 60000)
		return () => {
			stop()
			clearInterval(timer)
		}
	})
	$effect(() => onNextPeriod([items], () => void request.refetch()))
</script>

<section class="calendar-screen" aria-label={zh ? '近期' : 'Upcoming'}>
	<header class="cal-controls">
		<div class="top">
			<div class="period">
				<h1>{zh ? '近期' : 'Upcoming'}</h1>
				<p title={zone}>
					{zone} <span>· {request.data?.total ?? '—'} {zh ? '个任务' : 'tasks'}</span>
				</p>
			</div>
			<button class="action frame" onclick={() => nav.go('/calendar')}>
				<CalendarRange size={17} />{zh ? '日历' : 'Calendar'}
			</button>
		</div>
		<div class="second">
			<div class="windows">
				<select
					aria-label={zh ? '日期范围' : 'Date range'}
					value={options.preset}
					onchange={(e) => select(e.currentTarget.value)}
				>
					{#each presets as p}<option value={p[0]}>{p[zh ? 1 : 2]}</option>{/each}
					<option value="custom">{zh ? '自定区间' : 'Custom range'}</option>
				</select>
				<button class="action range" aria-label={zh ? '选择起止日期' : 'Choose dates'} onclick={custom}>
					{dateRange}
				</button>
			</div>
			<div class="filters">
				<label>
					<input
						type="checkbox"
						checked={options.showOverdue}
						onchange={(e) =>
							change(
								{ showOverdue: String(e.currentTarget.checked) },
								{ showOverdue: e.currentTarget.checked },
							)}
					/>{zh ? '包括更早的任务' : 'Include earlier tasks'}
				</label>
				<label>
					<input
						type="checkbox"
						checked={options.showNulls}
						onchange={(e) =>
							change({ showNulls: String(e.currentTarget.checked) }, { showNulls: e.currentTarget.checked })}
					/>{zh ? '包括无截止日期' : 'Include undated'}
				</label>
				{#each options.labels as label}<button
						class="action"
						onclick={() => change({ labels: options.labels.filter((id) => id !== label).join(',') })}
					>
						#{label}<X size={15} />
					</button>{/each}
			</div>
		</div>
	</header>
	{#if notice}<p class="issue" role="alert">{notice}</p>{/if}
	<div class="calendar-content" bind:this={body} aria-busy={request.isFetching}>
		{#if !options.valid}
			<div class="stage">
				<p>{zh ? '日期范围无效，请重新选择。' : 'Select a valid date range.'}</p>
				<button class="action solid" onclick={() => select('next7Days')}>
					{zh ? '未来 7 天' : 'Next 7 days'}
				</button>
			</div>
		{:else if request.isError}<Issue error={request.error} {lang} retry={() => request.refetch()} />
		{:else if !request.data}<div class="stage" role="status">
				{zh ? '正在读取近期任务…' : 'Loading tasks…'}
			</div>
		{:else if !groups.length}<div class="stage">
				<p>{zh ? '此范围内没有待办任务。' : 'No pending tasks in this range.'}</p>
				<button class="action" onclick={() => nav.go('/calendar')}>
					<Plus size={16} />{zh ? '去日历安排' : 'Open calendar'}
				</button>
			</div>
		{:else}
			{#each groups as [key, tasks] (key)}
				<section class={['group', { late: key === '!' }]}>
					<h2>
						{#if key === '!' || key === 'none'}
							{heading(key)}
						{:else}
							<button
								class="open-day"
								aria-label={(zh ? '在日历查看' : 'Open day') + ' · ' + fullDay(key, lang)}
								title={zh ? '在日历查看' : 'Open day'}
								onclick={() => openDay(key, tasks[0].due_date)}
							>
								<time datetime={key}>{Number(key.slice(8))}</time>
								<span>
									{heading(key)}
									<small>{calendarDateLabel(key, lang, { year: 'numeric', month: 'short' })}</small>
								</span>
							</button>
						{/if}
						<span class="digits">{tasks.length}</span>
					</h2>
					<ul>
						{#each tasks as task (task.id)}
							{const project = $derived(projectMap.get(task.project_id))}
							<li
								style:--swatch={safeColor(task.hex_color) || safeColor(project?.hex_color) || 'var(--line)'}
							>
								{#if can(task)}
									<button
										class="icon-key mark"
										aria-label={(zh ? '标记完成' : 'Mark done') + ' · ' + task.title}
										disabled={!ready || !!pending}
										onclick={() => finish(task)}
									>
										<Check size={17} />
									</button>
								{/if}
								<button
									class="open"
									data-upcoming={task.id}
									onclick={() => nav.select(task.id!)}
									onkeydown={(e) => keyboard(e, task.id)}
								>
									<span class="subject">
										<strong dir="auto">{task.title}</strong>
										<small>
											<span class="project" title={project?.title}>{project?.title}</span>
											{#if task.priority}
												<span class="priority">P{task.priority}</span>{/if}
											{#if task.repeat_after || task.repeat_mode}<Repeat size={14} />{/if}
											{#if task.comment_count}<MessageSquare size={13} />{task.comment_count}{/if}
											{#if task.is_unread}<b>{zh ? '未读' : 'Unread'}</b>{/if}
										</small>
									</span>
									{#if readable(task.due_date)}
										<time datetime={task.due_date} title={fullDay(readable(task.due_date), lang)}>
											{#if key === '!'}<span>{readable(task.due_date)}</span>{/if}
											<span>{calendarTimeLabel(task.due_date, zone, lang)}</span>
										</time>
									{/if}
									<ArrowUpRight size={16} />
								</button>
							</li>
						{/each}
					</ul>
				</section>
			{/each}
		{/if}
	</div>
	{#if pages > 1}<footer>
			<button
				class="icon-key"
				disabled={!ready || options.page <= 1}
				aria-label={zh ? '上一页' : 'Previous page'}
				onclick={() => change({ page: options.page - 1 })}
			>
				<ChevronLeft class="flow-icon" size={17} />
			</button>
			<span class="digits">{options.page} / {pages}</span>
			<button
				class="icon-key"
				disabled={!ready || options.page >= pages}
				aria-label={zh ? '下一页' : 'Next page'}
				onclick={() => change({ page: options.page + 1 })}
			>
				<ChevronRight class="flow-icon" size={17} />
			</button>
		</footer>{/if}
</section>
{#if picking}
	<Modal {lang} title={zh ? '选择起止日期' : 'Choose dates'} kicker={zone} close={() => (picking = false)}>
		<label class="field">
			{zh ? '开始日期' : 'First day'}<input
				type="date"
				min="1970-01-01"
				max="9998-12-30"
				bind:value={first}
			/>
		</label>
		<label class="field">
			{zh ? '最后一天（含当天）' : 'Last day, inclusive'}<input
				type="date"
				min={first}
				max="9998-12-30"
				bind:value={last}
			/>
		</label>
		{#snippet footer()}<button
				class="action solid"
				disabled={!first || !last || last < first}
				onclick={apply}
			>
				{zh ? '应用' : 'Apply'}
			</button>{/snippet}
	</Modal>
{/if}
{#if nav.current.task}<Inspect {session} {lang} {nav} {projects} />{/if}

<style>
	.calendar-content {
		padding: 4px clamp(8px, 1.15cqw, 22px);
	}
	.cal-controls .second {
		display: flex;
		flex-wrap: wrap;
		gap: 4px 20px;
	}
	.windows {
		display: flex;
		align-items: center;
		gap: 4px;
	}
	.cal-controls .windows select {
		width: auto;
		max-width: 13rem;
	}
	.cal-controls .filters {
		gap: 4px 16px;
		min-width: 0;
	}
	.range {
		padding-inline: 6px;
		color: var(--blue);
		font-size: 0.83rem;
		font-variant-numeric: tabular-nums;
	}
	.group {
		display: grid;
		grid-template-columns: clamp(204px, 19%, 270px) minmax(0, 1fr);
		margin: 8px auto 12px;
		background: var(--surface);
		border: 1px solid var(--line);
		border-top-color: var(--ink);
		max-width: 84rem;
	}
	h2 {
		display: flex;
		gap: 8px;
		align-items: center;
		justify-content: space-between;
		align-self: start;
		padding: 8px 12px;
		font: 700 1.05rem var(--display);
		margin: 0;
		position: sticky;
		top: 0;
	}
	h2 .digits {
		color: var(--blue);
		font-size: 0.7rem;
	}
	.open-day {
		display: flex;
		gap: 10px;
		align-items: center;
		text-align: start;
		font-size: 0.9rem;
		font-weight: 670;
		min-height: 44px;
	}
	.open-day time {
		display: grid;
		place-items: center;
		min-width: 40px;
		min-height: 40px;
		background: var(--ink);
		color: var(--surface);
		font: 730 1.5rem/1 var(--display);
	}
	.open-day:hover time,
	.open-day:focus-visible time {
		background: var(--accent);
		color: var(--hot);
	}
	.open-day small {
		font: 500 0.7rem var(--mono);
		margin-top: 3px;
	}
	.open-day:hover {
		color: var(--blue);
	}
	.late h2,
	.late time {
		color: var(--error);
	}
	ul {
		list-style: none;
		padding: 0;
		margin: 0;
		border-left: 1px solid var(--line);
		min-width: 0;
	}
	li {
		display: flex;
		align-items: center;
		padding: 0 12px;
		border-left: 3px solid var(--swatch);
		gap: 8px;
	}
	li + li {
		border-top: 1px solid var(--dim);
	}
	.mark :global(svg) {
		border: 1px solid var(--muted);
		color: transparent;
		border-radius: 4px;
		padding: 1px;
	}
	.mark:hover :global(svg),
	.mark:focus-visible :global(svg) {
		color: var(--blue);
		border-color: var(--blue);
	}
	.open {
		display: flex;
		align-items: center;
		gap: 14px;
		text-align: left;
		flex: 1;
		padding: 12px 0;
	}
	.open {
		min-width: 0;
	}
	.open time {
		font: 500 0.77rem var(--mono);
		color: var(--ink);
	}
	.open time span {
		display: block;
		white-space: nowrap;
	}
	.priority {
		font-variant-numeric: tabular-nums;
		font-weight: 650;
		flex: none;
		color: var(--blue);
	}
	.project {
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.open:hover strong {
		color: var(--blue);
	}
	.subject {
		display: grid;
		gap: 4px;
		flex: 1;
		min-width: 0;
		overflow-wrap: anywhere;
	}
	strong {
		font-size: 0.94rem;
	}
	small,
	time {
		font-size: 0.79rem;
		color: var(--muted);
	}
	time {
		font-variant-numeric: tabular-nums;
	}
	small {
		display: flex;
		align-items: center;
		gap: 6px;
		flex-wrap: wrap;
	}
	small b {
		color: var(--blue);
	}
	footer {
		display: flex;
		align-items: center;
		justify-content: center;
		gap: 16px;
		padding: 4px 8px;
		border-top: 1px solid var(--line);
	}
	.field + .field {
		margin-top: 16px;
	}
	.issue {
		margin: 8px 14px;
	}
	@container (max-width:720px) {
		.group {
			grid-template-columns: minmax(0, 1fr);
		}
		.open-day {
			font-size: 0.9rem;
			min-height: 44px;
		}
		.open-day time {
			min-height: 30px;
			min-width: 30px;
			font-size: 1.05rem;
		}
		.open-day span {
			display: flex;
			align-items: baseline;
			gap: 6px;
			flex-wrap: wrap;
		}
		h2 {
			position: static;
			background: var(--paper);
			padding: 0 8px;
			font-size: 1rem;
			min-height: 44px;
			border-bottom: 1px solid var(--line);
		}
		ul {
			border: 0;
		}
		li {
			padding: 0 7px;
			gap: 4px;
		}
		.open {
			gap: 6px;
			flex-wrap: wrap;
		}
		.open time {
			max-width: 6rem;
			text-align: right;
		}
		.range {
			font-size: 0.78rem;
		}
		.cal-controls .windows {
			width: 100%;
			justify-content: space-between;
		}
		.cal-controls .windows select {
			max-width: 62%;
		}
		.cal-controls .windows .range {
			justify-content: flex-end;
			flex: 1;
			min-width: 0;
			text-align: end;
			white-space: normal;
		}
		.cal-controls .filters {
			gap: 0 10px;
		}
		.cal-controls .filters label {
			font-size: 0.77rem;
		}
		.open {
			padding: 9px 0;
		}
		.open small {
			flex-wrap: nowrap;
		}
		.open time {
			font-size: 0.72rem;
		}
	}
	@container (max-width: 24rem) {
		.open > :global(svg:last-child) {
			display: none;
		}
		.open time {
			max-width: 5.25rem;
		}
		.open small {
			font-size: 0.72rem;
		}
	}
</style>
