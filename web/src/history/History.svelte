<script lang="ts">
	import { localize } from '../i18n/messages.svelte'
	import { onMount, tick, untrack } from 'svelte'
	import { createQuery } from '@tanstack/svelte-query'
	import {
		ArrowUpRight,
		ChevronLeft,
		ChevronRight,
		CalendarRange,
		ChevronDown,
		Mountain,
		CircleHelp,
		Flag,
		Search,
		X,
		RotateCcw,
	} from '@lucide/svelte'
	import { projectTimeline, projectHistory } from '@sdk/sdk.gen'
	import type { Project, Lang } from '../board/types'
	import type { Session } from '../core/session'
	import { projectURL, type Navigation } from '../core/navigation.svelte'
	import Issue from '../shell/Issue.svelte'
	import YearMap from './Map.svelte'
	import Lanes from './Lanes.svelte'
	import Events from './Events.svelte'
	import { rememberPosition, takePosition } from './position'
	import type { ReliefLayer } from './relief'
	import {
		filters,
		kinds,
		link,
		localDate,
		monthNumber,
		statuses,
		tabs,
		zoneFor,
		type Filter,
		type HistoryView,
		type Response,
	} from './dates'
	let {
		session,
		lang,
		nav,
		projects,
	}: { session: Session; lang: Lang; nav: Navigation; projects: Project[] } = $props()
	let zh = $derived(lang === 'zh-CN')
	let zone = $derived(zoneFor(session.user.settings?.timezone))
	let now = $state(Date.now())
	let today = $derived(localDate(zone, now))
	let current = $derived(Number(today.slice(0, 4)))
	let criteria = $derived(filters(nav.url.searchParams, current))
	let lifecycle = $derived(criteria.tab === 'lifecycle')
	let available = $derived(projects.filter((p) => (p.id ?? 0) > 0))
	let currentProject = $derived(available.find((project) => project.id === criteria.project))
	let allProjects = $derived(zh ? '全部项目' : 'All projects')
	let projectName = $derived(criteria.project ? currentProject?.title || '#' + criteria.project : allProjects)
	let title = $derived(zh ? '项目时间线' : 'Project timeline')
	let labels = $derived(zh ? ['计划进展', '项目里程碑'] : ['Schedules', 'Milestones'])
	let kindLabels = $derived(
		zh
			? ['完成和归档', '全部事件', '完成', '归档', '重新打开', '取消归档']
			: ['Completed and archived', 'All events', 'Completed', 'Archived', 'Reopened', 'Unarchived'],
	)
	let statusLabels = $derived(
		zh ? ['全部状态', '进行中', '已完成', '已归档'] : ['All statuses', 'Active', 'Completed', 'Archived'],
	)
	let search = $state('')
	let retained = $state.raw<Response>()
	let timer: ReturnType<typeof setTimeout>
	let composition = false
	let prior = $state<string>()
	let heading = $state<HTMLElement>()
	let host = $state<HTMLElement>()
	let terrain = $state<HTMLElement>()
	let terrainFallback = $state<HTMLElement>()
	let mapFocus = $state.raw<{ control: string; href: string }>()
	const returnPoint = untrack(() => takePosition(session, nav.url.href))
	let returning = $state.raw(returnPoint)
	let terrainProject = $state(untrack(() => returnPoint?.project))
	let layer = $state<ReliefLayer>(untrack(() => returnPoint?.layer ?? 'all'))

	const request = createQuery(() => {
		const pinned = criteria
		const { tab, year, day, page, kind, status, q, project, unknown } = pinned
		const query = { year, day, page, q, project, timezone: zone }
		return {
			networkMode: 'online' as const,
			queryKey: ['history', tab, { ...query, ...(tab === 'lifecycle' ? { kind, unknown } : { status }) }],
			refetchOnMount: returnPoint ? ('always' as const) : true,
			queryFn: async ({ signal }): Promise<Response> => {
				const params = { signal, client: session.client }
				const result: Response =
					tab === 'lifecycle'
						? {
								criteria: pinned,
								history: (await projectHistory({ ...params, query: { ...query, kind, unknown } })).data,
							}
						: {
								criteria: pinned,
								timeline: (await projectTimeline({ ...params, query: { ...query, status } })).data,
							}
				session.check()
				return result
			},
		}
	})

	let status = $derived((request.error as { status?: number } | null)?.status)
	let revoked = $derived(status !== undefined && [401, 403, 404].includes(status))
	let rechecking = $derived(!!returning && (request.isFetching || request.isPaused))
	let response = $derived(
		revoked || rechecking || (returning && request.isError) ? undefined : (request.data ?? retained),
	)
	let stale = $derived(!!response && !request.data)
	let viewed = $derived(stale && response ? response.criteria : criteria)
	let timeline = $derived(response?.timeline)
	let events = $derived(response?.history)
	let data = $derived(timeline ?? events)
	let totalPages = $derived(Math.max(1, data?.total_pages ?? 0))
	let shownYears = $derived(
		[
			...new Set([
				...Array.from({ length: 7 }, (_, i) => current + i - 5),
				...(events?.years ?? []),
				timeline?.first_year ?? 0,
				timeline?.last_year ?? 0,
				criteria.year,
			]),
		]
			.filter((y) => y >= 1970 && y <= 9998)
			.sort((a, b) => b - a),
	)
	let filtered = $derived(
		criteria.q ||
			criteria.project ||
			criteria.day ||
			criteria.unknown ||
			criteria.month ||
			(lifecycle ? criteria.kind !== 'milestones' : criteria.status !== 'all'),
	)
	let stats = $derived(
		timeline
			? [
					[zh ? '有日期的项目' : 'Dated projects', timeline.projects],
					[zh ? '排期天数' : 'Scheduled days', timeline.scheduled_days],
					[zh ? '已过天数' : 'Elapsed days', timeline.elapsed_days],
					[zh ? '任务完成' : 'Tasks done', (timeline.done_tasks ?? 0) + ' / ' + (timeline.dated_tasks ?? 0)],
					[zh ? '仅有截止日期' : 'Due only', timeline.deadline_only_tasks],
					[zh ? '逾期任务' : 'Overdue', timeline.overdue_tasks],
				]
			: events
				? [
						[zh ? '有事件的项目' : 'Projects with events', events.projects],
						[zh ? '项目事件' : 'Events', events.milestones],
						[zh ? '记录天数' : 'Days with events', events.active_days],
					]
				: [],
	)
	const allKinds = () =>
		({
			kind: 'milestones',
			status: 'all',
			q: undefined,
			project: undefined,
			day: undefined,
			month: undefined,
			unknown: undefined,
		}) as const
	function select(patch: Partial<Filter>, replace = true) {
		clearTimeout(timer)
		nav.go(link(criteria, patch), replace)
	}
	function chooseYear(year: number) {
		if (Number.isInteger(year) && year >= 1970 && year <= 9998) select({ year })
	}
	function chooseMonth(month?: number) {
		const day = month && criteria.day && month !== monthNumber(criteria.day) ? undefined : criteria.day
		select({ month, day, page: day === criteria.day ? criteria.page : 1 })
	}
	function chooseDay(date: string) {
		const day = criteria.day === date ? undefined : date
		const patch = {
			day,
			unknown: undefined,
			month: day && criteria.month ? monthNumber(day) : criteria.month,
		}
		const current = document.activeElement
		if (current instanceof HTMLElement && terrain?.contains(current) && current.dataset.terrainControl) {
			mapFocus = {
				control: current.dataset.terrainControl,
				href: new URL(link(criteria, patch), nav.url).href,
			}
		}
		select(patch)
	}
	function focus(id?: number) {
		select({ project: id || undefined, day: undefined, unknown: undefined })
	}
	function showView(view: HistoryView) {
		select({ view, page: criteria.page })
	}
	function findRecord(project: number) {
		const row = host?.querySelector<HTMLElement>('[data-history-project="' + project + '"]')
		const anchor = row?.querySelector<HTMLAnchorElement>('a')
		if (!anchor) return
		anchor.scrollIntoView({ block: 'nearest' })
		anchor.focus({ preventScroll: true })
	}
	function schedule() {
		clearTimeout(timer)
		if (composition) return
		const href = nav.url.href
		timer = setTimeout(() => {
			if (nav.url.href === href) select({ q: search.trim() || undefined, day: undefined, unknown: undefined })
		}, 300)
	}
	function projectLink(id: number) {
		const project = available.find((p) => p.id === id)
		return project ? projectURL(project) : '/projects/' + id
	}
	function go(event: MouseEvent, url: string) {
		if (
			event.defaultPrevented ||
			event.shiftKey ||
			event.metaKey ||
			event.altKey ||
			event.ctrlKey ||
			event.button !== 0
		)
			return
		event.preventDefault()
		const anchor = event.currentTarget
		const row = anchor instanceof HTMLElement ? anchor.closest<HTMLElement>('[data-history-row]') : undefined
		if (host && row?.dataset.historyRow) {
			rememberPosition(session, {
				row: row.dataset.historyRow,
				top: row.getBoundingClientRect().top - host.getBoundingClientRect().top,
				href: nav.url.href,
				project: terrainProject,
				layer,
			})
		}
		nav.go(url)
	}
	async function page(index: number) {
		select({ page: index })
		await tick()
		heading?.focus({ preventScroll: true })
		heading?.scrollIntoView({ block: 'start' })
	}

	$effect(() => {
		const target = nav.url.href
		if (prior !== target) {
			clearTimeout(timer)
			search = criteria.q ?? ''
			prior = target
		}
	})
	$effect(() => {
		if (revoked) {
			retained = undefined
			returning = undefined
			terrainProject = undefined
			return
		}
		const result = request.data
		if (!result) return
		retained = result
		const max = Math.max(1, (result.history ?? result.timeline).total_pages ?? 0)
		if (criteria.page > max) select({ page: max })
	})
	$effect(() => {
		const point = returning
		const panel = host
		if (!point) return
		if (point.href !== nav.url.href) {
			returning = undefined
			return
		}
		if (!panel || rechecking || !request.data || request.isError) return
		if (criteria.view === 'terrain' && !terrain && !terrainFallback) return
		returning = undefined
		const row = Array.from(panel.querySelectorAll<HTMLElement>('[data-history-row]')).find(
			(entry) => entry.dataset.historyRow === point.row,
		)
		const current = document.activeElement
		if (session.signal.aborted || (current !== document.body && current?.id !== 'main-content')) return
		if (row) {
			panel.scrollTop += row.getBoundingClientRect().top - panel.getBoundingClientRect().top - point.top
			row.querySelector<HTMLAnchorElement>('a')?.focus({ preventScroll: true })
		} else heading?.focus({ preventScroll: true })
	})
	$effect(() => {
		const point = mapFocus
		if (!point || !terrain || stale || request.isFetching) return
		mapFocus = undefined
		if (point.href !== nav.url.href || document.activeElement !== document.body || session.signal.aborted)
			return
		terrain
			.querySelector<HTMLElement>('[data-terrain-control="' + point.control + '"]')
			?.focus({ preventScroll: true })
	})
	onMount(() => {
		const refresh = () => {
			if (document.hidden) return
			const old = today
			now = Date.now()
			if (old !== today) request.refetch()
		}
		const clock = setInterval(refresh, 60_000)
		document.addEventListener('visibilitychange', refresh)
		return () => {
			clearTimeout(timer)
			clearInterval(clock)
			document.removeEventListener('visibilitychange', refresh)
		}
	})
</script>

<section class="history" aria-label={title} bind:this={host}>
	<header>
		<div class="caption">
			<div class="tape"></div>
			<h1>{title}</h1>
			<span>{zone}</span>
		</div>
		<div class="year">
			<button
				class="icon-key"
				aria-label={zh ? '上一年' : 'Previous year'}
				disabled={criteria.year <= 1970}
				onclick={() => chooseYear(criteria.year - 1)}
			>
				<ChevronLeft size={17} />
			</button>
			<select
				aria-label={zh ? '年份' : 'Year'}
				value={criteria.year}
				onchange={(e) => chooseYear(Number(e.currentTarget.value))}
			>
				{#each shownYears as y}<option value={y}>{y}</option>{/each}
			</select>
			<button
				class="icon-key"
				aria-label={zh ? '下一年' : 'Next year'}
				disabled={criteria.year >= 9998}
				onclick={() => chooseYear(criteria.year + 1)}
			>
				<ChevronRight size={17} />
			</button>
			<button class="action" onclick={() => chooseYear(current)}>{zh ? '今年' : 'This year'}</button>
		</div>
	</header>
	<nav aria-label={title}>
		{#each tabs as tab, i}
			{const href = $derived(link(criteria, { tab }))}
			<a
				class="action"
				{href}
				aria-current={criteria.tab === tab ? 'page' : undefined}
				onclick={(e) => go(e, href)}
			>
				{#if i}<Flag size={16} />{:else}<CalendarRange size={16} />{/if}{labels[i]}
			</a>
		{/each}
	</nav>
	<div class="filters">
		<label class="find">
			<Search size={16} />
			<input
				type="search"
				aria-label={zh ? '搜索项目' : 'Search projects'}
				placeholder={zh ? '搜索项目' : 'Search projects'}
				maxlength="250"
				value={search}
				oninput={(e) => {
					search = e.currentTarget.value
					schedule()
				}}
				oncompositionstart={() => {
					composition = true
					clearTimeout(timer)
				}}
				oncompositionend={() => {
					composition = false
					schedule()
				}}
			/>
		</label>
		<div class="filter-choice project-choice">
			<span class="filter-value" aria-hidden="true">{projectName}</span>
			<ChevronDown size={16} aria-hidden="true" />
			<select
				value={criteria.project ?? 0}
				aria-label={localize('task.attributes.project', zh ? '项目' : 'Project')}
				onchange={(e) => focus(Number(e.currentTarget.value))}
			>
				<option value={0}>{allProjects}</option>
				{#if criteria.project && !currentProject}<option value={criteria.project}>
						#{criteria.project}
					</option>{/if}
				{#each available as project (project.id)}<option value={project.id}>{project.title}</option>{/each}
			</select>
		</div>
		<div class="filter-choice status-choice">
			<span class="filter-value" aria-hidden="true">
				{lifecycle
					? kindLabels[kinds.indexOf(criteria.kind)]
					: statusLabels[statuses.indexOf(criteria.status)]}
			</span>
			<ChevronDown size={16} aria-hidden="true" />
			{#if lifecycle}
				<select
					value={criteria.kind}
					aria-label={zh ? '事件类型' : 'Event type'}
					onchange={(e) =>
						select({ kind: e.currentTarget.value as Filter['kind'], day: undefined, unknown: undefined })}
				>
					{#each kinds as value, i}<option {value}>{kindLabels[i]}</option>{/each}
				</select>
			{:else}
				<select
					value={criteria.status}
					aria-label={zh ? '项目状态' : 'Project status'}
					onchange={(e) => select({ status: e.currentTarget.value as Filter['status'], day: undefined })}
				>
					{#each statuses as value, i}<option {value}>{statusLabels[i]}</option>{/each}
				</select>
			{/if}
		</div>
		{#if filtered}<button class="action" onclick={() => select(allKinds())}>
				<X size={15} />{localize('filters.clear', zh ? '清除筛选' : 'Clear filters')}
			</button>{/if}
		<button
			class="icon-key"
			title={zh ? '刷新' : 'Refresh'}
			aria-label={zh ? '刷新' : 'Refresh'}
			disabled={request.isFetching || request.isPaused}
			onclick={() => request.refetch()}
		>
			<RotateCcw size={16} />
		</button>
	</div>
	{#if request.isError && (!response || revoked)}
		<Issue {lang} error={request.error} retry={() => request.refetch()} />
	{:else if !response}
		<div class="stage" role="status">
			{#if request.isPaused}
				{zh ? '等待网络连接…' : 'Waiting for a connection…'}
			{:else}{zh ? '正在读取项目记录…' : 'Loading project records…'}{/if}
		</div>
	{:else}
		{#if request.isFetching || request.isError || request.isPaused}
			<div class="notice" role="status">
				{#if request.isPaused}
					{zh ? '等待网络连接…' : 'Waiting for a connection…'}
				{:else if request.isError}
					{zh ? '刷新失败，暂时保留上次内容。' : 'Refresh failed. Showing previous results.'}
				{:else}{zh ? '正在更新…' : 'Refreshing…'}{/if}
				{#if stale}
					{viewed.year} · {labels[viewed.tab === 'lifecycle' ? 1 : 0]} · {zh
						? '上次筛选结果'
						: 'Previous filters'}
					{viewed.day ?? ''}
					{viewed.q ?? ''}
					{viewed.project ? '#' + viewed.project : ''}
				{/if}
				{#if request.isError && !request.isPaused}<button
						class="action solid"
						onclick={() => request.refetch()}
					>
						{localize('sharing.retry', zh ? '重试' : 'Retry')}
					</button>{/if}
			</div>
		{/if}
		<div inert={stale}>
			<div class="panel">
				<div class="stats">
					{#each stats as pair}
						<div><span>{pair[0]}</span><strong>{pair[1] ?? 0}</strong></div>
					{/each}
				</div>
				<div class="map-choice" role="group" aria-label={zh ? '时间线地图视图' : 'Timeline map view'}>
					<button aria-pressed={criteria.view === 'calendar'} onclick={() => showView('calendar')}>
						<CalendarRange size={15} />{zh ? '日历' : 'Calendar'}
					</button>
					<button aria-pressed={criteria.view === 'terrain'} onclick={() => showView('terrain')}>
						<Mountain size={15} />{zh ? '地形' : 'Terrain'}
					</button>
				</div>
				{#snippet dateMap()}
					{#key viewed.tab + '-' + viewed.year}
						<YearMap
							year={viewed.year}
							days={data?.days ?? {}}
							{lang}
							lifecycle={!!events}
							month={viewed.month}
							selected={viewed.day}
							today={timeline?.today || today}
							onday={chooseDay}
							onmonth={chooseMonth}
						/>
					{/key}
				{/snippet}
				{#if criteria.view === 'terrain'}
					{#await import('./Relief.svelte')}
						<p role="status" class="map-loading">{zh ? '正在打开地形…' : 'Opening terrain…'}</p>
					{:then module}
						<div bind:this={terrain}>
							<module.default
								{response}
								month={viewed.month}
								selected={viewed.day}
								today={timeline?.today || today}
								{zone}
								{lang}
								project={terrainProject ?? viewed.project}
								bind:layer
								onday={chooseDay}
								onmonth={chooseMonth}
								onproject={(id) => (terrainProject = id ?? 0)}
								onlocate={findRecord}
							/>
						</div>
					{:catch}
						<div bind:this={terrainFallback}>
							<p role="status">{zh ? '暂时无法打开地形。' : 'The terrain is temporarily unavailable.'}</p>
							{@render dateMap()}
						</div>
					{/await}
				{:else}
					{@render dateMap()}
				{/if}
				<details class="help">
					<summary><CircleHelp size={15} /> {zh ? '如何计算' : 'How this is calculated'}</summary>
					{#if timeline}
						<p>
							{zh
								? '按直属任务的明确起止区间统计，缺结束时采用已设截止时间。同一天只计一次，空档保留。仅有截止日期的任务只在日期上标点。'
								: 'Only direct tasks with valid ranges cover days. A due date can supply a missing end. Gaps remain empty and due-only tasks appear as dots.'}
						</p>
						<p>
							{zh
								? '实色表示已过的排期，斜纹表示未来，虚线框表示有排期但还未计入已过日期。提前完成的任务按实际完成日期截止。排期天数不代表工时。当前进度按有日期任务等权平均，已完成计 100%。'
								: 'Solid marks elapsed dates, stripes mark upcoming dates, and dashed outlines mark scheduled days without elapsed coverage. Early completion cuts off elapsed coverage. Days do not measure hours. Current progress averages dated tasks equally, completed tasks count as 100%.'}
						</p>
					{:else}
						<p>
							{zh
								? '仅按服务端记录的项目完成、归档及恢复操作统计。创建时间只用于追溯项目，不推算排期。项目状态显示当前值。'
								: 'Only recorded project events count. Creation dates provide a reference, never a schedule. Status reflects the current project.'}
						</p>
					{/if}
				</details>
			</div>
			{#if timeline && (timeline.invalid_tasks || timeline.incomplete_tasks || timeline.undated_tasks)}
				<div class="quality">
					<strong>{zh ? '当前筛选范围 · 所有年份' : 'All years within current filters'}</strong>
					{#if timeline.undated_tasks}<span>
							{timeline.undated_tasks}
							{zh
								? '个任务无日期，未纳入'
								: timeline.undated_tasks === 1
									? 'undated task excluded'
									: 'undated tasks excluded'}
						</span>{/if}
					{#if timeline.incomplete_tasks}<span>
							{timeline.incomplete_tasks}
							{zh
								? '个缺开始或结束且无截止日期，未纳入'
								: timeline.incomplete_tasks === 1
									? 'incomplete range excluded'
									: 'incomplete ranges excluded'}
						</span>{/if}
					{#if timeline.invalid_tasks}<span>
							{timeline.invalid_tasks}
							{zh
								? '个日期无效，有效截止点仍保留'
								: timeline.invalid_tasks === 1
									? 'invalid date, valid deadlines retained'
									: 'invalid dates, valid deadlines retained'}
						</span>{/if}
				</div>
			{/if}
			{#if events?.scope}
				<div class="quality">
					<strong>{zh ? '当前项目状态 · 不限年份' : 'Current states across all years'}</strong>
					<span>{localize('project.projects', zh ? '项目' : 'Projects')} {events.scope.projects ?? 0}</span>
					<span>{zh ? '已完成' : 'Complete'} {events.scope.completed ?? 0}</span>
					<span>{localize('project.archived', zh ? '已归档' : 'Archived')} {events.scope.archived ?? 0}</span>
				</div>
			{/if}
			<div class="records" bind:this={heading} tabindex="-1">
				<h2>
					{viewed.unknown ? (zh ? '日期未知' : 'Undated') : (viewed.day ?? viewed.year)}
					{events ? (zh ? '项目事件' : 'Project events') : zh ? '项目安排' : 'Project schedules'} · {data?.total ??
						0}
				</h2>
				{#if viewed.day || viewed.unknown}
					<button class="action" onclick={() => select({ day: undefined, unknown: undefined })}>
						<X size={15} />{zh ? '全年记录' : 'Whole year'}
					</button>
				{/if}
				{#if events?.unknown && !viewed.unknown}<button
						class="action"
						onclick={() => select({ unknown: true, day: undefined })}
					>
						{zh ? '日期未知' : 'Unknown date'} · {events.unknown}
					</button>{/if}
			</div>
			{#if timeline?.items?.length}
				<Lanes
					items={timeline.items}
					year={viewed.year}
					month={viewed.month}
					today={timeline.today || today}
					selected={viewed.day}
					project={viewed.project}
					{lang}
					onday={chooseDay}
					onfocus={focus}
					link={projectLink}
					{go}
				/>
			{:else if events?.items?.length}
				<Events items={events.items} unknown={!!viewed.unknown} {lang} {zone} link={projectLink} {go} />
			{:else}
				<div class="stage">
					<p>{zh ? '这个范围内没有记录。' : 'No records in this range.'}</p>
					{#if events}
						<p>
							{zh
								? '完成任务不会自动完成项目。项目管理员可以在项目菜单中标记完成或归档。'
								: 'Finishing tasks does not close a project. A project admin can mark it complete or archive it from the project menu.'}
						</p>
						<button class="action solid" onclick={() => select({ tab: 'timeline' }, false)}>
							{zh ? '查看任务日期安排' : 'See scheduled work'}
						</button>
					{:else}
						<p>
							{zh
								? '只有明确排期或截止日期才进入时间线。'
								: 'Only scheduled ranges or due dates appear here.'}
						</p>
					{/if}
					{#if shownYears.some((y) => y !== viewed.year && [timeline?.first_year, timeline?.last_year, ...(events?.years ?? [])].includes(y))}
						<div class="years">
							{#each shownYears
								.filter((y) => y !== viewed.year && [timeline?.first_year, timeline?.last_year, ...(events?.years ?? [])].includes(y))
								.slice(0, 5) as y}
								<button class="action" onclick={() => chooseYear(y)}>{y}</button>
							{/each}
						</div>
					{/if}
					<a class="action" href="/projects" onclick={(e) => go(e, '/projects')}>
						{zh ? '前往项目列表' : 'Project list'}<ArrowUpRight size={16} />
					</a>
				</div>
			{/if}
			{#if totalPages > 1}
				<footer>
					<button class="action" disabled={viewed.page <= 1} onclick={() => page(viewed.page - 1)}>
						<ChevronLeft size={15} />{localize('misc.previous', zh ? '上一页' : 'Previous')}
					</button>
					<span>{viewed.page} / {totalPages}</span>
					<button class="action" disabled={viewed.page >= totalPages} onclick={() => page(viewed.page + 1)}>
						{localize('misc.next', zh ? '下一页' : 'Next')}<ChevronRight size={15} />
					</button>
				</footer>
			{/if}
		</div>
	{/if}
</section>

<style>
	.history {
		flex: 1;
		min-width: 0;
		min-height: 0;
		overflow: auto;
		padding: clamp(14px, 2.1vw, 48px);
		container: history / inline-size;
	}
	.history > header,
	.caption,
	.year,
	nav,
	.filters,
	.find,
	.stats,
	.notice,
	.quality,
	.records,
	footer,
	.years {
		display: flex;
		align-items: center;
		gap: 8px;
		flex-wrap: wrap;
		min-width: 0;
	}
	.history > header {
		justify-content: space-between;
		gap: 12px;
	}
	h1,
	h2 {
		margin: 0;
		letter-spacing: -0.036em;
		overflow-wrap: anywhere;
		line-height: 1.28;
	}
	h1 {
		font-size: clamp(1.6rem, 2.35vw, 2.35rem);
	}
	h2 {
		font-size: 1.2rem;
	}
	.caption {
		gap: 12px;
	}
	.caption .tape {
		width: 24px;
		min-width: 0;
		height: 26px;
	}
	.caption span {
		color: var(--muted);
		font: 500 0.75rem var(--mono);
		overflow-wrap: anywhere;
	}
	select,
	.filter-choice,
	.find {
		min-height: 38px;
		min-width: 0;
		max-width: 100%;
		border: 1px solid var(--line);
		border-radius: 0;
		padding: 5px 9px;
		background: var(--surface);
		color: var(--ink);
		font-size: 0.875rem;
	}
	.year select {
		font: 650 1rem var(--mono);
	}
	.year {
		gap: 2px;
	}
	nav {
		margin-top: 12px;
		border-bottom: 2px solid var(--ink);
		gap: 0;
	}
	nav a {
		min-height: 41px;
		padding: 8px 18px;
		font-size: 0.9375rem;
		text-decoration: none;
	}
	nav a[aria-current] {
		background: var(--ink);
		color: var(--surface);
		position: relative;
	}
	nav a[aria-current]:before {
		position: absolute;
		content: '';
		inset: 0 auto 0 0;
		width: 5px;
		background: var(--accent);
	}
	@media (forced-colors: active) {
		nav a[aria-current] {
			forced-color-adjust: none;
			background: Highlight;
			color: HighlightText;
			text-decoration: underline;
		}
		nav a[aria-current]:before {
			background: HighlightText;
		}
	}
	.filters {
		padding: 10px 0;
	}
	.filter-choice {
		position: relative;
		/* WebKit includes the invisible native option's intrinsic width in scrollable overflow. */
		overflow: clip;
		display: grid;
		grid-template-columns: minmax(0, 1fr) auto;
		align-items: center;
		gap: 5px;
		max-width: min(100%, 19rem);
	}
	.filter-value {
		overflow-wrap: anywhere;
	}
	.filter-choice select {
		position: absolute;
		inset: 0;
		width: 100%;
		height: 100%;
		opacity: 0;
		cursor: pointer;
	}
	.filter-choice:focus-within {
		outline: 2px solid var(--blue);
		outline-offset: 1px;
	}
	.find {
		flex-wrap: nowrap;
	}
	.find input {
		border: none;
		background: none;
		flex: 1;
		min-width: 0;
		padding: 0;
	}
	.find input::placeholder {
		color: var(--muted);
		opacity: 1;
	}
	.find input:focus-visible {
		outline: none;
	}
	.find:focus-within {
		outline: 2px solid var(--blue);
		outline-offset: -1px;
	}
	.notice,
	.quality {
		padding: 10px 13px;
		font-size: 0.825rem;
		line-height: 1.6;
		color: var(--muted);
		gap: 6px 20px;
	}
	.notice {
		color: var(--warn);
	}
	.quality {
		border-inline-start: 4px solid var(--line);
	}
	.panel {
		border: 1px solid var(--line);
		background: var(--surface);
		padding: clamp(12px, 1.4cqi, 26px);
	}
	.stats {
		gap: 12px 0;
		padding-bottom: 16px;
	}
	.map-choice {
		display: flex;
		gap: 1px;
		margin-block-end: 10px;
	}
	.map-choice button {
		display: inline-flex;
		align-items: center;
		gap: 5px;
		padding-inline: 9px;
		min-block-size: 34px;
		background: var(--surface);
		border: 1px solid var(--line);
		color: var(--ink);
	}
	.map-choice button[aria-pressed='true'] {
		box-shadow: inset 0 -3px var(--accent);
		font-weight: 720;
		border-color: var(--ink);
	}
	.map-loading {
		display: grid;
		place-items: center;
		min-height: 180px;
		color: var(--muted);
	}
	@media (pointer: coarse) {
		.map-choice button {
			min-height: 44px;
		}
	}
	@media (forced-colors: active) {
		.map-choice button[aria-pressed='true'] {
			border-block-end-width: 4px;
		}
	}
	.stats > div {
		flex: 1;
		padding-inline: 16px;
		border-inline-start: 1px solid var(--line);
		min-width: 6.4rem;
	}
	.stats > div:first-child {
		border-inline-start: none;
		padding-inline-start: 0;
	}
	.stats span {
		display: block;
		color: var(--muted);
		font-size: 0.825rem;
		line-height: 1.3;
	}
	.stats strong {
		display: block;
		font: 800 clamp(1.35rem, 2.25cqi, 2.55rem)/1.1 var(--display);
		letter-spacing: -0.035em;
		margin-top: 5px;
		overflow-wrap: anywhere;
		font-variant-numeric: tabular-nums;
	}
	.help {
		margin-top: 12px;
		font-size: 0.8125rem;
		color: var(--muted);
		border-top: 1px solid var(--line);
		padding-top: 8px;
	}
	.help summary {
		cursor: pointer;
		line-height: 1.7;
		width: fit-content;
	}
	.help p {
		max-width: 78ch;
		line-height: 1.65;
	}
	.records {
		margin-top: 18px;
		border-bottom: 2px solid var(--ink);
		padding-bottom: 7px;
		min-height: 42px;
	}
	.records h2 {
		margin-inline-end: auto;
	}
	footer,
	.years {
		justify-content: center;
		margin-block: 16px;
	}
	footer span {
		font: 550 0.84rem var(--mono);
	}
	.stage p {
		margin: auto;
		line-height: 1.5;
	}
	.stage a {
		text-decoration: none;
	}
	[inert] {
		opacity: 0.85;
	}
	@container history (max-width:840px) {
		.stats {
			display: grid;
			grid-template-columns: repeat(3, minmax(0, 1fr));
		}
		.stats > div {
			min-width: 0;
			padding: 0 10px;
		}
		.stats > div:nth-child(3n + 1) {
			border: none;
			padding-inline-start: 0;
		}
	}
	@container history (max-width:620px) {
		.caption {
			gap: 7px;
		}
		.caption .tape {
			width: 17px;
		}
		.caption span {
			font-size: 0.7rem;
		}
		.year {
			width: 100%;
			justify-content: space-between;
		}
		nav a {
			flex: 1 1 auto;
			padding-inline: 7px;
			font-size: 0.875rem;
		}
		.filters {
			display: grid;
			grid-template-columns: minmax(0, 4fr) minmax(0, 3fr) auto;
			gap: 6px;
		}
		.find {
			grid-column: 1/3;
			min-height: 44px;
		}
		.filters .icon-key {
			grid-column: 3;
			grid-row: 1;
		}
		.filter-choice {
			min-height: 44px;
			padding-inline: 6px;
			font-size: 1rem;
			align-self: stretch;
		}
		.status-choice {
			grid-column: 2/4;
		}
		.filters .action {
			grid-column: 1/-1;
		}
		select,
		.find input,
		.history button {
			min-height: 44px;
			font-size: 1rem;
		}
		.find {
			padding-block: 0;
		}
		.stats {
			padding-bottom: 10px;
		}
		.stats span {
			font-size: 0.765rem;
			overflow-wrap: anywhere;
		}
		.stats > div {
			padding-inline: 7px;
		}
		.quality {
			gap: 3px 12px;
		}
		.stats strong {
			font-size: clamp(1.05rem, 5.25cqi, 1.35rem);
		}
		h2 {
			font-size: 1.075rem;
		}
	}
</style>
