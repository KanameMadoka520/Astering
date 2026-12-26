<script lang="ts">
	import { onNextPeriod } from '../tasks/periods'
	import { onMount, tick } from 'svelte'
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
	import { boardView } from '../core/navigation.svelte'
	import { criteria, grouped, presets, time, upcoming } from './upcoming'
	import { addCalendarDays, calendarDateAt, calendarDateLabel, calendarTimeLabel } from './calendar'
	import { link, fullDay, type Context, type Patch } from './model'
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
	let options = $derived(criteria(nav.url.searchParams, now, zone, week))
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
	let nextDay = $derived(addCalendarDays(today, 1))
	let ready = $derived(!request.isFetching && !request.isError && options.valid)
	const readable = (date?: string) => calendarDateAt(date, zone)
	const displayTo = $derived(options.to ? calendarDateAt(new Date(Date.parse(options.to) - 1), zone) : '')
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
						: calendarDateLabel(key, lang, { weekday: 'short', month: 'short', day: 'numeric' })
	function change(patch: Patch) {
		nav.go(link(nav.url, { page: null, ...patch }), true)
		if (body) body.scrollTop = 0
	}
	function custom() {
		first = readable(options.from) || today
		last = displayTo || today
		picking = true
	}
	function select(value: string) {
		const pair = presets.find((v) => v[0] === value)
		if (pair) change({ from: pair[3], to: pair[4] })
		else custom()
	}
	function apply() {
		if (!first || !last || last < first) return
		const from = time(first, now, zone, week),
			to = time(addCalendarDays(last, 1), now, zone, week)
		if (!from || !to) return
		change({ from, to })
		picking = false
	}
	function can(task: Task) {
		const p = projectMap.get(task.project_id)
		return p && !p.is_archived && (p.max_permission ?? 0) >= 1 && p.views?.length && !task.routine?.enabled
	}
	async function finish(task: Task) {
		if (!can(task) || pending || !ready || !task.id) return
		const id = task.id
		pending = id
		notice = ''
		try {
			const p = projectMap.get(task.project_id)!
			await boardSource(session, p, boardView(p) ?? p.views![0]).actions.onupdate(task, { done: true })
		} catch {
			notice = zh ? '未能确认完成，请刷新后核对。' : 'Could not confirm completion. Refresh to check.'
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
		const timer = setInterval(() => (now = Date.now()), 60000)
		return () => clearInterval(timer)
	})
	$effect(() => onNextPeriod([items], () => void request.refetch()))
</script>

<section class="calendar-screen" aria-label={zh ? '近期' : 'Upcoming'}>
	<header class="cal-controls">
		<div class="top">
			<div class="period">
				<h1>{zh ? '近期' : 'Upcoming'}</h1>
				<p>{zone} · {request.data?.total ?? '—'} {zh ? '个任务' : 'tasks'}</p>
			</div>
			<button class="action frame" onclick={() => nav.go('/calendar')}>
				<CalendarRange size={17} />{zh ? '日历' : 'Calendar'}
			</button>
		</div>
		<div class="second">
			<select
				aria-label={zh ? '日期范围' : 'Date range'}
				value={options.preset}
				onchange={(e) => select(e.currentTarget.value)}
			>
				{#each presets as p}<option value={p[0]}>{p[zh ? 1 : 2]}</option>{/each}
				<option value="custom">{zh ? '自定区间' : 'Custom range'}</option>
			</select>
			<button class="action range" aria-label={zh ? '选择起止日期' : 'Choose dates'} onclick={custom}>
				{readable(options.from)} – {displayTo}
			</button>
		</div>
		<div class="filters">
			<label>
				<input
					type="checkbox"
					checked={options.showOverdue}
					onchange={(e) => change({ showOverdue: String(e.currentTarget.checked) })}
				/>{zh ? '包括更早的任务' : 'Include earlier tasks'}
			</label>
			<label>
				<input
					type="checkbox"
					checked={options.showNulls}
					onchange={(e) => change({ showNulls: String(e.currentTarget.checked) })}
				/>{zh ? '包括无截止日期' : 'Include undated'}
			</label>
			{#each options.labels as label}<button
					class="action"
					onclick={() => change({ labels: options.labels.filter((id) => id !== label).join(',') })}
				>
					#{label}<X size={15} />
				</button>{/each}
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
					<h2>{heading(key)}<span class="digits">{tasks.length}</span></h2>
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
											{project?.title}
											{#if task.priority}
												· P{task.priority}{/if}
											{#if task.repeat_after || task.repeat_mode}<Repeat size={14} />{/if}
											{#if task.comment_count}<MessageSquare size={13} />{task.comment_count}{/if}
											{#if task.is_unread}<b>{zh ? '未读' : 'Unread'}</b>{/if}
										</small>
									</span>
									{#if readable(task.due_date)}
										<time title={fullDay(readable(task.due_date), lang)}>
											{#if key === '!'}{readable(task.due_date)}
											{/if}{calendarTimeLabel(task.due_date, zone, lang)}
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
				<ChevronLeft size={17} />
			</button>
			<span class="digits">{options.page} / {pages}</span>
			<button
				class="icon-key"
				disabled={!ready || options.page >= pages}
				aria-label={zh ? '下一页' : 'Next page'}
				onclick={() => change({ page: options.page + 1 })}
			>
				<ChevronRight size={17} />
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
		padding: 10px clamp(8px, 2.1cqw, 38px);
	}
	.range {
		padding-inline: 6px;
		color: var(--blue);
		font-size: 0.83rem;
		font-variant-numeric: tabular-nums;
	}
	.group {
		display: grid;
		grid-template-columns: clamp(130px, 16%, 230px) minmax(0, 1fr);
		margin: 10px auto 19px;
		background: var(--surface);
		border: 1px solid var(--line);
		border-top-color: var(--ink);
		max-width: 84rem;
	}
	h2 {
		display: flex;
		align-items: baseline;
		gap: 12px;
		align-self: start;
		padding: 16px;
		font: 700 1.05rem var(--display);
		margin: 0;
		position: sticky;
		top: 0;
	}
	h2 span {
		color: var(--muted);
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
			grid-template-columns: 1fr;
		}
		h2 {
			position: static;
			background: var(--paper);
			padding: 10px 12px;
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
		.cal-controls .second {
			flex-wrap: wrap;
		}
		.cal-controls .second select {
			width: auto;
		}
	}
</style>
