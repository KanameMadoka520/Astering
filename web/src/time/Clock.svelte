<script lang="ts">
	import { localize } from '../i18n/messages.svelte'
	import { onMount } from 'svelte'
	import { createQuery } from '@tanstack/svelte-query'
	import { ListFilter, Pencil, Plus, RefreshCw, Square, Trash2 } from '@lucide/svelte'
	import type { Navigation } from '../core/navigation.svelte'
	import { Failure, type Session } from '../core/session'
	import { projectURL } from '../core/navigation.svelte'
	import type { Project, Lang } from '../board/types'
	import { zoneFor } from '../history/dates'
	import { zoned } from '../views/schedule'
	import Modal from '../drive/Modal.svelte'
	import Pager from '../integrations/Pager.svelte'
	import '../integrations/panel.css'
	import { duration, display, parse, link, defaults, type Entry, type Filters } from './model'
	import { entries, timer, tasks, stop, refresh } from './service'
	import Edit from './Edit.svelte'
	import Filter from './Filter.svelte'

	let {
		session,
		lang,
		projects,
		nav,
	}: { session: Session; lang: Lang; projects: Project[]; nav: Navigation } = $props()
	let zh = $derived(lang === 'zh-CN'),
		clock = $derived(zoned(zoneFor(session.user.settings?.timezone)))
	let now = $state(Date.now()),
		busy = $state(false),
		message = $state(''),
		status = $state('')
	let selected = $state.raw<Entry>(),
		mode = $state<'filter' | 'new' | 'edit' | 'delete' | 'stop'>()
	let filters = $derived(parse(nav.url.searchParams))
	let criteria = $derived(filters ?? defaults())
	const listing = createQuery(() => ({ ...entries(session, criteria), enabled: !!filters }))
	const current = createQuery(() => timer(session))
	let active = $derived(current.isError ? null : current.data)
	let rows = $derived(listing.isError ? [] : (listing.data?.items ?? []))
	let ids = $derived(
		[
			...new Set([criteria.task, active?.task_id ?? 0, ...rows.map((row) => row.task_id)].filter(Boolean)),
		].sort((a, b) => a - b),
	)
	const titles = createQuery(() => ({ ...tasks(session, '', ids), enabled: !!ids.length }))
	let labels = $derived(new Map(titles.isError ? [] : titles.data?.map((row) => [row.id, row.name])))
	let byId = $derived(new Map(projects.map((p) => [p.id, p])))
	let total = $derived(rows.reduce((sum, row) => sum + duration(row, now), 0))
	let running = $derived(!!active || rows.some((row) => !row.end_time))
	let today = $derived(criteria.from === 'now/d' && criteria.to === 'now/d+1d')
	let lastDay = ''
	$effect(() => {
		if (!running) return
		const next = () => {
			if (!document.hidden) now = Date.now()
		}
		next()
		const t = setInterval(next, 1000)
		return () => clearInterval(t)
	})
	onMount(() => {
		const tick = () => {
			if (document.hidden) return
			now = Date.now()
			const day = clock.local(new Date(now).toISOString()).slice(0, 10)
			if (lastDay && day !== lastDay && (criteria.from.includes('now') || criteria.to.includes('now')))
				void listing.refetch()
			lastDay = day
		}
		tick()
		const t = setInterval(tick, 60000)
		document.addEventListener('visibilitychange', tick)
		return () => {
			clearInterval(t)
			document.removeEventListener('visibilitychange', tick)
		}
	})
	function choose(row: Entry, action: 'edit' | 'delete' | 'stop') {
		if (row.user_id !== session.user.id) return
		selected = row
		mode = action
		message = status = ''
	}
	function close(text = '') {
		selected = mode = undefined
		status = text
	}
	function apply(f?: Filters) {
		close()
		if (f) nav.go(link(f))
	}
	function title(row: Entry) {
		return row.task_id
			? labels.get(row.task_id) || (zh ? '任务' : 'Task') + ' #' + row.task_id
			: byId.get(row.project_id)?.title || (zh ? '项目' : 'Project') + ' #' + row.project_id
	}
	function open(row: Entry) {
		if (row.task_id) nav.go('/tasks/' + row.task_id)
		else {
			const project = byId.get(row.project_id)
			if (project) nav.go(projectURL(project, session.user.settings))
		}
	}
	async function finish() {
		if (!selected || busy || selected.user_id !== session.user.id) return
		busy = true
		try {
			await stop(session, selected)
			close(zh ? '已停止计时。' : 'Timer stopped.')
		} catch (error) {
			close()
			message =
				error instanceof Failure && error.status === 412
					? zh
						? '正在运行的计时器已改变。请检查最新记录。'
						: 'Timer changed elsewhere. Check the latest entry.'
					: zh
						? '未能确认停止，请核对计时器。'
						: 'Stop unconfirmed. Verify the running timer.'
		} finally {
			await refresh(session)
			busy = false
		}
	}
	const date = (iso: string) => clock.local(iso).replace('T', ' ')
</script>

<div class="integration drive-ui">
	<div class="integral">
		<header>
			<div>
				<span class="digits"><span class="tape"></span> ASTERING / TIME LOG</span>
				<h1>{localize('timeTracking.title', zh ? '工时追踪' : 'Time tracking')}</h1>
				<p class="hint">{clock.zone} · {zh ? '按开始时间排列' : 'Ordered by start time'}</p>
			</div>
			<button class="action frame" onclick={() => (mode = 'filter')}>
				<ListFilter size={16} />{localize('filters.title', zh ? '筛选' : 'Filters')}
			</button>
			<button
				class="action solid"
				disabled={!filters || current.isFetching || current.isError}
				onclick={() => {
					close()
					mode = 'new'
				}}
			>
				<Plus size={16} />{localize('timeTracking.logTime', zh ? '记录工时' : 'Log time')}
			</button>
		</header>
		<section class="summary">
			<div class="group spread">
				<div>
					<small>{zh ? '本页合计（全部成员）' : 'On this page · all listed people'}</small>
					<div class="reading">{display(total)}</div>
				</div>
				<button
					class="action frame"
					aria-label={zh ? '刷新工时' : 'Refresh entries'}
					disabled={busy || listing.isFetching || current.isFetching}
					onclick={() => {
						message = ''
						void session.cache.invalidateQueries({ queryKey: ['projects'] })
						void session.cache.invalidateQueries({ queryKey: ['time-tasks'] })
						void refresh(session)
					}}
				>
					<RefreshCw size={17} />
				</button>
			</div>
			{#if current.isError}<p class="issue" role="alert">
					{zh
						? '无法确认当前计时器，请刷新后再试。'
						: 'Could not verify the current timer. Refresh to retry.'}
				</p>
			{:else if active}<div class="group spread live">
					<div>
						<strong>{zh ? '正在计时' : 'Running'} · {display(duration(active, now))}</strong>
						<p>{title(active)} · {date(active.start_time)}</p>
						{#if Date.parse(active.start_time) > now}
							<p class="issue" role="alert">
								{zh
									? '起点晚于设备当前时间。请核对设备时间，或更正计时起点。'
									: 'The timer starts in the future. Check your device clock or correct the start time.'}
							</p>
							<button class="action frame" disabled={busy} onclick={() => active && choose(active, 'edit')}>
								<Pencil size={14} />{zh ? '更正起点' : 'Correct start time'}
							</button>
						{/if}
					</div>
					<button class="action solid" disabled={busy} onclick={() => active && choose(active, 'stop')}>
						<Square size={14} />{localize('timeTracking.stop', zh ? '停止计时' : 'Stop timer')}
					</button>
				</div>
			{:else if !current.isPending}<p class="hint">
					{zh ? '当前没有运行中的计时器。' : 'No active timer.'}
				</p>{/if}
			{#if status}<p role="status">{status}</p>{/if}
			{#if message}<p class="issue" role="alert">{message}</p>{/if}
		</section>
		<section>
			<div class="group spread">
				<h2>{zh ? '工时记录' : 'Time entries'} · {listing.isError ? '—' : (listing.data?.total ?? '—')}</h2>
				{#if nav.url.search}<button class="action frame" onclick={() => apply(defaults())}>
						{zh ? '重置筛选' : 'Reset filters'}
					</button>{/if}
			</div>
			<div class="group">
				{#if filters}
					<span class="chip">
						{today ? (localize('input.datepicker.today', zh ? '今天' : 'Today')) : (filters.from || '…') + ' → ' + (filters.to || '…')}
					</span>
					{#if filters.project}<span class="chip">
							{byId.get(filters.project)?.title || '#' + filters.project}
						</span>{/if}
					{#if filters.task}<span class="chip">{labels.get(filters.task) || '#' + filters.task}</span>{/if}
					{#if filters.user}<span class="chip">@{filters.user}</span>{/if}
					{#if filters.q}<span class="chip">{filters.q}</span>{/if}
				{/if}
			</div>
			{#if !filters}<p class="issue" role="alert">
					{zh ? '筛选链接无效，请重置。' : 'Invalid filter link. Reset filters.'}
				</p>
			{:else if listing.isError}<p role="alert" class="issue">
					{zh ? '未能读取工时。请检查筛选范围、成员和访问权限。' : 'Check filters, person and access.'}
				</p>
				<button class="action frame" onclick={() => listing.refetch()}>{localize('sharing.retry', zh ? '重试' : 'Retry')}</button>
			{:else if listing.data}
				{#if listing.data.skipped}<p class="issue">
						{zh ? '有记录不完整，已排除在合计之外。' : 'Incomplete entries excluded from the total.'}
					</p>{/if}
				{#each rows as row (row.id)}
					<article>
						<div class="entry">
							<div class="group">
								<span class="digits">#{row.id}</span>
								<button
									class="resource"
									disabled={!row.task_id && !byId.has(row.project_id)}
									onclick={() => open(row)}
								>
									{title(row)}
								</button>
								<span class="chip">
									{row.user_id === session.user.id
										? zh
											? '自己'
											: 'Me'
										: (zh ? '成员' : 'Member') + ' #' + row.user_id}
								</span>
							</div>
							<p class="hint">
								{date(row.start_time)} → {row.end_time ? date(row.end_time) : zh ? '计时中' : 'Running'}
							</p>
							{#if row.comment}<p class="remark">{row.comment}</p>{/if}
						</div>
						<div class="group">
							<strong class="elapsed">{display(duration(row, now))}</strong>
							{#if row.user_id === session.user.id}
								<button class="action frame" disabled={busy} onclick={() => choose(row, 'edit')}>
									<Pencil size={15} />{localize('menu.edit', zh ? '编辑' : 'Edit')}
								</button>
								<button class="action frame critical" disabled={busy} onclick={() => choose(row, 'delete')}>
									<Trash2 size={15} />{localize('misc.delete', zh ? '删除' : 'Delete')}
								</button>
							{/if}
						</div>
					</article>
				{:else}<p>{zh ? '此范围内没有工时记录。' : 'No entries in this range.'}</p>{/each}
			{:else}<p role="status">{zh ? '正在读取工时…' : 'Loading time entries…'}</p>{/if}
		</section>
		{#if listing.data && !listing.isError && filters}<Pager
				{zh}
				page={filters.page}
				pages={listing.data.pages}
				busy={listing.isFetching}
				go={(page) => apply({ ...criteria, page })}
			/>{/if}
	</div>
</div>
{#if mode === 'filter'}
	<Filter {session} {lang} {clock} {projects} {labels} filters={criteria} close={apply} />
{:else if mode === 'stop'}
	<Modal
		{lang}
		title={localize('timeTracking.stop', zh ? '停止计时' : 'Stop timer')}
		kicker={clock.zone}
		locked={busy}
		close={() => close()}
	>
		{#if selected}<p>{title(selected)} · {date(selected.start_time)}</p>
			<strong>{display(duration(selected, now))}</strong>{/if}
		{#snippet footer()}
			<button class="action frame" disabled={busy} onclick={() => close()}>{localize('misc.cancel', zh ? '取消' : 'Cancel')}</button>
			<button class="action solid" disabled={busy} onclick={finish}>{zh ? '确认停止' : 'Stop now'}</button>
		{/snippet}
	</Modal>
{:else if mode}
	<Edit
		{lang}
		{session}
		{nav}
		{clock}
		{rows}
		{active}
		{projects}
		{mode}
		{labels}
		filters={criteria}
		row={selected}
		{close}
	/>
{/if}

<style>
	.summary {
		background:
			linear-gradient(90deg, transparent 11px, var(--line) 11px 12px) repeat-x left top/12px 7px,
			var(--surface) !important;
		border-bottom: 3px solid var(--ink) !important;
	}
	.summary small {
		color: var(--muted);
	}
	.reading,
	.elapsed,
	.live strong {
		font-family: ui-monospace, monospace;
		font-variant-numeric: tabular-nums;
		letter-spacing: -0.03em;
	}
	.reading {
		font-weight: 730;
		font-size: clamp(1.75rem, 4vw, 2.7rem);
		line-height: 1.2;
	}
	.live {
		border-inline-start: 5px solid var(--accent);
		padding: 10px 12px;
		background: var(--paper);
	}
	.entry {
		display: grid;
		min-width: 0;
		gap: 6px;
	}
	.resource {
		font-size: 0.96rem;
		font-weight: 650;
		overflow-wrap: anywhere;
		white-space: normal;
		text-align: start;
		padding: 4px 0;
		color: var(--blue);
	}
	.remark {
		white-space: pre-wrap;
		overflow-wrap: anywhere;
	}
</style>
