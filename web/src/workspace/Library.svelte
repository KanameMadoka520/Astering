<script lang="ts">
	import { localize } from '../i18n/messages.svelte'
	import { openView } from '../core/viewLoader'
	import { onMount, untrack } from 'svelte'
	import { SvelteSet } from 'svelte/reactivity'
	import {
		catalogPlace,
		saveCatalog,
		catalogRows,
		catalogStats,
		projectStatuses,
		sectionSize,
		type ProjectStatus,
	} from './catalog'

	import { Plus, ArrowUpRight, Search, Star, ChevronRight, LayoutGrid, List } from '@lucide/svelte'
	import { hasImage } from '../backdrops/model'
	import { safeColor } from '../board/cards'
	import { allowPreparation } from '../board/prepare'
	import { localKey, recentProjects } from '../settings/preferred'
	import { displayPreference } from '../core/displayPreference'
	import { projectURL, type Navigation } from '../core/navigation.svelte'
	import type { Lang, Project } from '../board/types'
	import { createQuery } from '@tanstack/svelte-query'
	import { projectTasksList } from '@sdk/sdk.gen'
	import type { Session } from '../core/session'
	import { favoriteActions } from '../filters/favorites.svelte'
	import Issue from '../shell/Issue.svelte'
	import ProjectForm from './ProjectForm.svelte'
	let editing = $state.raw<Project | 'create'>()
	let {
		projects,
		virtualProjects = [],
		lang,
		nav,
		compact = false,
		session,
	}: {
		projects: Project[]
		virtualProjects?: Project[]
		lang: Lang
		nav: Navigation
		compact?: boolean
		session: Session
	} = $props()
	const key = $props.id()
	const restore = untrack(() => catalogPlace(session, projects, compact, virtualProjects))
	const favorites = untrack(() => favoriteActions(session))
	const layouts = ['details', 'cards'] as const
	type Layout = (typeof layouts)[number]
	const layoutPref = untrack(() =>
		displayPreference(session, 'catalog.layout', layouts, 'details', localKey(session.user, 'projectLayout')),
	)
	let layout = $state(layoutPref.load())
	$effect(() => layoutPref.watch((value) => (layout = value)))
	const cards = $derived(!compact && layout === 'cards')
	function selectLayout(next: Layout) {
		if (layout === next) return
		layout = layoutPref.save(next)
	}
	const mountedCovers = new SvelteSet<number>()
	// Scrolling a card just past the edge should not tear down its photo.
	// Retain only the most recent offscreen cards, never the whole catalog.
	const nearby = new Set<number>()
	function releaseNearby(keep = 0) {
		while (nearby.size > keep) {
			const id = nearby.values().next().value!
			nearby.delete(id)
			mountedCovers.delete(id)
		}
	}
	const automaticCovers = allowPreparation(
		(navigator as Navigator & { connection?: Parameters<typeof allowPreparation>[0] }).connection,
	)
	let coverObserver: IntersectionObserver | undefined
	function watchCover(element: HTMLElement) {
		const id = Number(element.dataset.cover)
		if (typeof IntersectionObserver !== 'undefined') {
			coverObserver ??= new IntersectionObserver(
				(entries) => {
					for (const { target, isIntersecting } of entries) {
						if (!target.isConnected) continue
						const project = Number((target as HTMLElement).dataset.cover)
						if (isIntersecting) {
							nearby.delete(project)
							mountedCovers.add(project)
						} else if (mountedCovers.has(project)) nearby.add(project)
					}
					// Three recently scrolled rows for a phone or a four-column grid.
					releaseNearby(document.hidden ? 0 : window.innerWidth <= 560 ? 3 : 12)
				},
				{ rootMargin: '120px 0px' },
			)
			coverObserver.observe(element)
		}
		return () => {
			coverObserver?.unobserve(element)
			nearby.delete(id)
			mountedCovers.delete(id)
		}
	}
	const virtualPageSize = 6
	const statusPref = untrack(() =>
		displayPreference(
			session,
			'catalog.status',
			projectStatuses,
			'active',
			'person.' + session.user.id + '.projectStatus',
		),
	)
	let pendingStatus = $state<ProjectStatus>()
	let text = $state(restore?.text ?? ''),
		pinned = $state(restore?.pinned ?? false),
		status = $state(statusPref.load()),
		preview = $state<number | null>(null)
	let zh = $derived(lang === 'zh-CN')
	let starred = $derived(zh ? '收藏任务' : 'Starred tasks')
	let virtualPage = $state(restore?.virtualPage ?? 0)
	let virtualRows = $derived(
		compact || session.guest || (status !== 'all' && status !== 'active')
			? []
			: catalogRows(virtualProjects, status, pinned, text, (project) =>
					project.id === -1 ? starred : undefined,
				).filter((project) => favorites.visible(project.id)),
	)
	let virtualCount = $derived(Math.ceil(virtualRows.length / virtualPageSize))
	let virtualPosition = $derived(Math.min(virtualPage, Math.max(0, virtualCount - 1)))
	let statuses = $derived({
		active: localize('projectStatus.active', zh ? '进行中' : 'Active'),
		completed: localize('projectStatus.completed', zh ? '已完成' : 'Completed'),
		archived: localize('project.archived', zh ? '已归档' : 'Archived'),
		all: localize('projectList.statusAll', zh ? '全部' : 'All'),
	})
	let shown = $derived(catalogRows(projects, status, pinned, text))
	let stats = $derived(catalogStats(projects))
	let names = $derived(new Map(projects.map((project) => [project.id, project.title])))
	let root = $state<HTMLElement>()
	let guide = $state<HTMLElement>()
	let markers: NodeListOf<HTMLElement> | undefined
	let page = $state(0),
		frame = 0
	let latest = $derived(compact && !session.guest ? recentProjects(session.user, projects) : [])
	const recentPref = untrack(() => {
		const legacy = localKey(session.user, 'recent')
		return displayPreference(
			session,
			'catalog.summary',
			['recent', 'index', 'auto'] as const,
			'auto',
			legacy && legacy + '.mode',
		)
	})
	let recentMode = $state(recentPref.load())
	let recentChoice = $derived(recentMode === 'auto' ? undefined : recentMode === 'recent')
	let recent = $derived(recentChoice !== false && latest.length > 0)
	$effect(() => recentPref.watch((value) => (recentMode = value)))
	$effect(() => statusPref.watch((value) => (pendingStatus = value)))
	$effect(() => {
		const next = pendingStatus
		if (next === undefined || editing) return
		status = next
		pendingStatus = undefined
	})
	function toggleRecent() {
		recentMode = recentPref.save(recent ? 'index' : 'recent')
	}
	let rows = $derived(
		compact
			? recent
				? latest
				: [...projects]
						.sort(
							(a, b) =>
								Number(!!b.is_favorite) - Number(!!a.is_favorite) ||
								(b.updated ?? '').localeCompare(a.updated ?? ''),
						)
						.slice(0, 6)
			: shown,
	)
	let pages = $derived(!compact && rows.length > sectionSize * 2 ? Math.ceil(rows.length / sectionSize) : 0)
	function scroll() {
		if (!pages || frame) return
		frame = requestAnimationFrame(() => {
			frame = 0
			if (!root || !guide) return
			if (!markers?.length) return
			// A native list keeps find-in-page and the tab sequence intact. Only
			// test log2(n/18) section boundaries once per frame when scrolling.
			const limit = guide.getBoundingClientRect().bottom + 14
			let start = 0,
				end = markers.length
			while (start < end) {
				const mid = (start + end) >>> 1
				if (markers[mid].getBoundingClientRect().top <= limit) start = mid + 1
				else end = mid
			}
			page =
				root.scrollTop + root.clientHeight >= root.scrollHeight - 2
					? markers.length - 1
					: Math.max(0, start - 1)
		})
	}
	let stop: AbortController | undefined
	function jump(position: number, center = false) {
		const link = root?.querySelector<HTMLAnchorElement>('[data-row="' + position + '"] a.record')
		if (!root || !link) return
		stop?.abort()
		if (position === 0 && !center) root.scrollTo({ top: 0, behavior: 'instant' })
		else link.closest('article')?.scrollIntoView({ block: center ? 'center' : 'start', behavior: 'instant' })
		link.focus({ preventScroll: true })
		scroll()
		if (!position || compact) return
		// Browsers can restore scroll after popstate and resolve the heights of
		// previously skipped rows in a later frame. Re-align this exact target
		// only until the next interaction, for at most two frames.
		const token = (stop = new AbortController())
		const abort = () => token.abort()
		for (const event of ['pointerdown', 'keydown', 'wheel', 'touchstart'])
			root.addEventListener(event, abort, { signal: token.signal, passive: true })
		const settle = (again: boolean) => {
			if (!token.signal.aborted && root && document.activeElement === link && link.isConnected) {
				const bounds = link.getBoundingClientRect()
				const edge = root.getBoundingClientRect()
				const top = (guide?.getBoundingClientRect().bottom ?? edge.top) + 4
				if (center) {
					if (bounds.top < top || bounds.bottom > edge.bottom)
						link.scrollIntoView({ block: 'center', behavior: 'instant' })
				} else if (Math.abs(bounds.top - top) > 1)
					root.scrollBy({ top: bounds.top - top, behavior: 'instant' })
				scroll()
				if (again) {
					requestAnimationFrame(() => settle(false))
					return
				}
			}
			abort()
		}
		requestAnimationFrame(() => settle(true))
	}
	onMount(() => {
		const leave = () => {
			if (document.hidden) releaseNearby()
		}
		document.addEventListener('visibilitychange', leave)
		if (restore && document.activeElement === document.body) {
			if (restore.id < 0)
				root?.querySelector<HTMLAnchorElement>('[data-virtual-project="' + restore.id + '"]')?.focus()
			else {
				const position = rows.findIndex((row) => row.id === restore.id)
				jump(position, position % sectionSize !== 0)
			}
		}
		return () => {
			document.removeEventListener('visibilitychange', leave)
			stop?.abort()
			cancelAnimationFrame(frame)
			coverObserver?.disconnect()
		}
	})
	$effect(() => {
		const current = preview
		if (current && !rows.some((row) => row.id === current)) preview = null
		void rows
		void cards
		markers = guide && root?.querySelectorAll<HTMLElement>('article[data-range]')
		if (guide) scroll()
	})
	const tasks = createQuery(() => ({
		queryKey: ['upcoming', 'project', preview],
		enabled: !!preview,
		queryFn: async ({ signal }) =>
			(
				await projectTasksList({
					client: session.client,
					signal,
					path: { project: preview! },
					query: { filter: 'done = false', sort_by: ['updated'], order_by: ['desc'], per_page: 4 },
				})
			).data,
	}))
	function link(e: MouseEvent, url: string, id?: number) {
		if (e.ctrlKey || e.altKey || e.metaKey || e.shiftKey) return
		e.preventDefault()
		if (id)
			saveCatalog(session, {
				id,
				text,
				pinned,
				compact,
				virtualPage: virtualPosition,
			})
		nav.go(url)
	}
	function selectStatus(next: ProjectStatus) {
		status = statusPref.save(next)
		preview = null
		virtualPage = 0
	}
	function clearFilters() {
		text = ''
		pinned = false
		selectStatus('all')
	}
</script>

<section bind:this={root} onscroll={scroll} class={{ catalog: true, compact, cards, long: !!pages }}>
	<svg class="glyphs" width="0" height="0" aria-hidden="true">
		<symbol id={key + '-star'} viewBox="0 0 24 24"><Star size={24} fill="currentColor" /></symbol>
	</svg>
	{#if compact}
		<header>
			<h2>{recent ? (zh ? '最近查看' : 'Recent') : zh ? '项目索引' : 'Project index'}</h2>
			{#if latest.length}
				<button class="action" onclick={toggleRecent}>
					{recent ? (zh ? '项目索引' : 'Index') : zh ? '最近查看' : 'Recent'}
				</button>
			{/if}
			<a class="action" href="/projects" onclick={(e) => link(e, '/projects')}>
				{zh ? '全部' : 'All'} <span class="digits">{projects.length}</span>
				<ArrowUpRight size={16} />
			</a>
		</header>
	{:else}
		<header>
			<h1>
				{localize('project.projects', zh ? '项目' : 'Projects')}
				<span id={key + '-count'} class="digits">{shown.length} / {projects.length}</span>
			</h1>
			<div class="search">
				<button class="action primary" onclick={() => (editing = 'create')}>
					<Plus size={18} />{localize('project.create.header', zh ? '新建项目' : 'New project')}
				</button>
				{#if projects.length || virtualProjects.length}
					<label>
						<Search size={16} /><input
							type="search"
							bind:value={
								() => text,
								(value) => {
									text = value
									virtualPage = 0
								}
							}
							placeholder={zh ? '项目名、编号或 #ID' : 'Name, code or #ID'}
							aria-label={localize('project.search', zh ? '搜索项目' : 'Search projects')}
						/>
					</label>
					<button
						class="action"
						aria-pressed={pinned}
						onclick={() => {
							pinned = !pinned
							virtualPage = 0
						}}
					>
						<Star size={16} />{localize('project.pseudo.favorites.title', zh ? '仅收藏' : 'Favorites')}
					</button>
				{/if}
			</div>
		</header>
		{#if projects.length}
			<div class="catalog-controls">
				<div class="statuses" role="group" aria-label={zh ? '项目状态' : 'Project status'}>
					{#each projectStatuses as option}
						<button class="action" aria-pressed={status === option} onclick={() => selectStatus(option)}>
							{statuses[option]} <span class="status-count">{stats.counts[option]}</span>
						</button>
					{/each}
				</div>
				{#if !compact && !session.guest}
					<div
						class="layout-options"
						role="group"
						aria-label={localize('projectList.layout', zh ? '项目视图' : 'Project layout')}
					>
						<button
							class="action"
							aria-pressed={layout === 'details'}
							onclick={() => selectLayout('details')}
						>
							<List size={16} aria-hidden="true" />
							{localize('projectList.layoutDetails', zh ? '详情列表' : 'Details')}
						</button>
						<button class="action" aria-pressed={layout === 'cards'} onclick={() => selectLayout('cards')}>
							<LayoutGrid size={16} aria-hidden="true" />
							{localize('projectList.layoutCards', zh ? '卡片网格' : 'Cards')}
						</button>
					</div>
				{/if}
			</div>
			{#if stats.overlap}
				<p class="status-help">
					{zh
						? '同时已完成和已归档的项目会计入两个分类。'
						: 'Projects that are both completed and archived count in both filters.'}
				</p>
			{/if}
		{/if}
	{/if}
	{#if !compact && !rows.length}
		{#if projects.length}
			<div class="empty" data-empty="no-matches">
				<p>
					{localize(
						'projectList.noMatches',
						zh ? '没有项目符合当前搜索和状态。' : 'No projects match the current search and status.',
					)}
				</p>
				<button class="action" onclick={clearFilters}>{zh ? '清除筛选' : 'Clear Filters'}</button>
			</div>
		{:else}
			<div class="empty" data-empty="no-projects">
				<h2>{localize('projectList.emptyTitle', zh ? '还没有项目' : 'No projects yet')}</h2>
				<p>{zh ? '创建一个项目，开始安排任务。' : 'Create a project to plan your tasks.'}</p>
			</div>
		{/if}
	{/if}
	{#if pages}
		<nav bind:this={guide} aria-label={zh ? '按位置跳转' : 'Jump to projects'}>
			<button
				class="icon-key"
				disabled={page <= 0}
				aria-label={zh ? '上一组项目' : 'Previous projects'}
				onclick={() => jump((page - 1) * sectionSize)}
			>
				<ChevronRight size={16} />
			</button>
			<select
				class="digits"
				value={page}
				onchange={(event) => jump(Number(event.currentTarget.value) * sectionSize)}
				aria-label={zh ? '项目序号范围' : 'Project range'}
				aria-describedby={key + '-count'}
			>
				{#each Array(pages) as _, index}
					<option value={index}>
						{index * sectionSize + 1}–{Math.min((index + 1) * sectionSize, rows.length)}
					</option>
				{/each}
			</select>
			<span class={['digits', 'range-end', { large: rows.length > 999 }]} aria-hidden="true">
				/{rows.length}
			</span>
			<button
				class="icon-key"
				disabled={page >= pages - 1}
				aria-label={zh ? '下一组项目' : 'Next projects'}
				onclick={() => jump((page + 1) * sectionSize)}
			>
				<ChevronRight size={16} />
			</button>
		</nav>
	{/if}
	<div class="catalog-entries">
		{#each rows as p, index (p.id)}
			{const open = $derived(preview === p.id)}
			{const parent = $derived(!compact && p.parent_project_id ? names.get(p.parent_project_id) : undefined)}
			<article
				data-row={index}
				data-range={pages && index % sectionSize === 0 ? index : undefined}
				class={{ expanded: open }}
				style:--project-color={safeColor(p.hex_color?.replace(/^#/, ''))}
			>
				<div class="entry-heading">
					<button
						class="icon-key expand"
						title={zh ? '预览' : 'Preview'}
						aria-label={(zh ? '预览 ' : 'Preview ') + p.title}
						onclick={() => (preview = open ? null : p.id!)}
						aria-expanded={open}
						aria-describedby={key + '-id-' + p.id}
					>
					</button>
					<a
						class="record"
						href={projectURL(p, session.user.settings)}
						onclick={(e) => link(e, projectURL(p, session.user.settings), p.id)}
					>
						{#if cards}
							<div class="card-banner" aria-hidden="true">
								{#if automaticCovers && hasImage(p) && !session.guest}
									<div class="card-cover" data-cover={p.id} {@attach watchCover}>
										{#if mountedCovers.has(p.id!)}
											{#await openView('backdrops/Picture', () => import('../backdrops/Picture.svelte')) then picture}
												<picture.default {session} project={p} />
											{:catch}
												<!-- The color plate remains available if the image viewer cannot load. -->
											{/await}
										{/if}
									</div>
								{/if}
							</div>
						{/if}
						<span class="digits" id={key + '-id-' + p.id}>{p.identifier || '#' + p.id}</span>
						<strong>
							<span class="record-title">
								<span>{p.title}</span>
								{#if session.user.settings?.default_project_id === p.id}
									<small class="primary">{localize('misc.default', zh ? '默认' : 'Default')}</small>
								{/if}
								{#if p.is_favorite}
									<svg width="13" height="13" aria-hidden="true"><use href={'#' + key + '-star'} /></svg>
								{/if}
							</span>
							{#if parent}<small class="parent">{parent}</small>{/if}
						</strong>
						<span class="role">
							{#if p.is_completed}<span class="milestone">
									{localize('projectStatus.completed', zh ? '已完成' : 'Completed')}
								</span>{/if}
							{#if !compact && p.is_archived}<span class="milestone archived">
									{localize('project.archived', zh ? '已归档' : 'Archived')}
								</span>{/if}
							<span class="access">
								{p.max_permission === 2
									? zh
										? '管理'
										: 'Admin'
									: p.max_permission === 1
										? zh
											? '可编辑'
											: 'Editor'
										: zh
											? '只读'
											: 'Viewer'}
							</span>
						</span>
					</a>
					{#if !compact && (p.max_permission ?? 0) >= (p.is_archived ? 2 : 1)}
						<button
							class="icon-key revise"
							title={p.is_archived ? (zh ? '恢复' : 'Restore') : localize('menu.edit', zh ? '编辑' : 'Edit')}
							aria-label={(p.is_archived ? (zh ? '恢复 ' : 'Restore ') : zh ? '编辑 ' : 'Edit ') + p.title}
							onclick={() => (editing = p)}
							aria-describedby={key + '-id-' + p.id}
						>
						</button>
					{/if}
				</div>
				{#if open}
					<div class="preview">
						{#if (!cards || !automaticCovers) && hasImage(p) && !session.guest}
							<div class="cover">
								{#await openView('backdrops/Picture', () => import('../backdrops/Picture.svelte')) then picture}
									<picture.default {session} project={p} alt={zh ? '项目背景' : 'Project background'} />
								{:catch}
									<p role="status">{zh ? '背景预览暂时不可用。' : 'Background preview unavailable.'}</p>
								{/await}
							</div>
						{/if}
						{#if tasks.isError}<Issue {lang} error={tasks.error} retry={() => tasks.refetch()} />
						{:else if tasks.data}
							<p>{zh ? '未完成' : 'Open'} · {tasks.data.total}</p>
							{#each tasks.data.items ?? [] as task (task.id)}
								{const target = $derived(projectURL(p, session.user.settings) + '?task=' + task.id)}
								<a href={target} onclick={(e) => link(e, target)}>{task.title} <ArrowUpRight size={14} /></a>
							{/each}
							{#if !compact && !session.guest && p.id && p.id > 0 && !p.is_archived}
								{const station = $derived('/?station=' + p.id + '&view=current')}
								<a class="station-link" href={station} onclick={(e) => link(e, station, p.id)}>
									{zh ? '在工作台查看全部待办' : 'View open tasks in workspace'}
									<ArrowUpRight size={14} />
								</a>
							{/if}
						{:else}<p>{zh ? '正在读取任务…' : 'Loading tasks…'}</p>{/if}
					</div>
				{/if}
			</article>
		{:else}
			{#if compact}
				<div class="stage">
					{projects.length
						? zh
							? '没有匹配的项目'
							: 'No matching projects'
						: zh
							? '还没有可访问的项目'
							: 'No projects available'}
				</div>{/if}
		{/each}
	</div>
	{#if virtualRows.length}
		<section class="virtual" aria-labelledby={key + '-virtual'}>
			<h2 id={key + '-virtual'}>{zh ? '收藏与已保存的筛选条件' : 'Favorites and saved filters'}</h2>
			<ul>
				{#each virtualRows.slice(virtualPosition * virtualPageSize, (virtualPosition + 1) * virtualPageSize) as item (item.id)}
					{const url = $derived(projectURL(item, session.user.settings))}
					<li>
						<a
							class="action"
							href={url}
							data-virtual-project={item.id}
							onclick={(event) => link(event, url, item.id)}
						>
							{item.id === -1 ? starred : item.title}<ArrowUpRight size={16} />
						</a>
					</li>
				{/each}
			</ul>
			{#if virtualCount > 1}
				<div class="virtual-pages">
					<button
						class="action"
						disabled={!virtualPosition}
						onclick={() => (virtualPage = virtualPosition - 1)}
					>
						{zh ? '上一页筛选' : 'Previous filters'}
					</button>
					<span class="digits" role="status">{virtualPosition + 1} / {virtualCount}</span>
					<button
						class="action"
						disabled={virtualPosition >= virtualCount - 1}
						onclick={() => (virtualPage = virtualPosition + 1)}
					>
						{zh ? '下一页筛选' : 'Next filters'}
					</button>
				</div>
			{/if}
		</section>
	{/if}
</section>

{#if editing}
	<ProjectForm
		{nav}
		{session}
		{lang}
		{projects}
		current={editing === 'create' ? undefined : editing}
		close={(p) => {
			editing = undefined
			if (p) nav.go(projectURL(p, session.user.settings))
		}}
	/>
{/if}

<style>
	.virtual {
		margin-block: 20px;
		border-block-start: 1px solid var(--line);
		padding-block-start: 14px;
	}
	.virtual h2 {
		font-size: 1rem;
		margin: 0 0 8px;
	}
	.virtual ul {
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(min(100%, 220px), 1fr));
		gap: 6px;
		list-style: none;
		margin: 0;
		padding: 0;
	}
	.virtual a {
		width: 100%;
		min-block-size: 44px;
		justify-content: space-between;
		overflow-wrap: anywhere;
	}
	.virtual-pages {
		display: flex;
		justify-content: flex-end;
		align-items: center;
		gap: 4px;
		margin-block-start: 6px;
	}
	.glyphs {
		position: absolute;
		overflow: hidden;
		pointer-events: none;
	}
	/* Pure geometric marks avoid cloning 3 SVG symbol trees per record.
     * Each button still owns its native name, state, and focus outline. */
	.expand::before,
	.revise::before,
	.record::after {
		content: '';
		display: block;
		flex: none;
		width: 16px;
		height: 16px;
		background: currentColor;
	}
	.expand::before {
		clip-path: polygon(34% 22%, 41% 15%, 76% 50%, 41% 85%, 34% 78%, 62% 50%);
	}
	.expand[aria-expanded='true']::before {
		transform: rotate(90deg);
	}
	.revise::before {
		clip-path: polygon(
			evenodd,
			8% 92%,
			13% 67%,
			74% 6%,
			81% 6%,
			94% 19%,
			94% 26%,
			33% 87%,
			8% 92%,
			19% 81%,
			28% 79%,
			71% 36%,
			64% 29%,
			21% 72%,
			19% 81%,
			8% 92%,
			70% 22%,
			77% 15%,
			85% 23%,
			78% 30%,
			70% 22%
		);
	}
	.record::after {
		clip-path: polygon(25% 15%, 84% 15%, 84% 74%, 74% 74%, 74% 32%, 22% 84%, 15% 77%, 67% 25%, 25% 25%);
	}
	@media (forced-colors: active) {
		.expand::before,
		.revise::before,
		.record::after {
			forced-color-adjust: none;
			background: ButtonText;
		}
	}
	.long article {
		content-visibility: auto;
		contain-intrinsic-block-size: auto 48px;
	}
	.long article:focus-within,
	.long article.expanded {
		content-visibility: visible;
	}
	nav {
		display: flex;
		align-items: center;
		justify-content: flex-end;
		gap: 4px;
		position: sticky;
		inset-block-start: 0;
		z-index: 2;
		background: var(--paper);
		border-bottom: 1px solid var(--line);
		padding-block: 3px;
	}
	nav .range-end {
		white-space: nowrap;
		flex: none;
		font-size: 0.8rem;
	}
	@container library (max-width:380px) {
		.range-end.large {
			display: none;
		}
	}
	nav button:first-child {
		transform: rotate(180deg);
	}
	nav button {
		flex-shrink: 0;
	}
	select {
		border: 1px solid var(--line);
		background: var(--surface);
		color: inherit;
		padding-inline: 8px;
		border-radius: 4px;
		min-width: 0;
		height: 40px;
	}
	nav select.digits {
		max-width: 14rem;
		color: var(--ink);
	}
	@container library (max-width:440px) {
		.long article {
			contain-intrinsic-block-size: auto 66px;
		}
		nav {
			justify-content: center;
		}
		nav button,
		nav select {
			min-height: 44px;
		}
		nav button {
			width: 44px;
		}
	}

	.record-title .primary {
		font-size: 0.72rem;
		color: var(--blue);
		font-weight: 550;
	}
	.cover {
		height: clamp(72px, 18cqw, 180px);
		overflow: hidden;
		display: grid;
		place-items: center;
		position: relative;
	}
	.cover :global(img) {
		position: absolute;
		inset: 0;
	}

	.catalog {
		min-width: 0;
		container: library/inline-size;
	}
	.catalog:not(.compact) {
		padding: clamp(16px, 4vw, 70px);
		overflow: auto;
		flex: 1;
	}
	.catalog.long:not(.compact) {
		padding-block-start: 0;
		scroll-padding-block-start: 56px;
	}
	.long header {
		margin-block-start: clamp(16px, 4vw, 70px);
	}
	.long nav {
		min-height: 52px;
		box-sizing: border-box;
	}
	header,
	.entry-heading,
	.search,
	label,
	.record {
		display: flex;
		align-items: center;
		gap: 12px;
	}
	header {
		margin-bottom: 4px;
		justify-content: space-between;
		flex-wrap: wrap;
		border-bottom: 2px solid var(--ink);
		padding-bottom: 8px;
		min-height: 44px;
	}
	h1,
	h2 {
		margin: 0;
		letter-spacing: -0.04em;
	}
	h2 {
		font-size: 1.28rem;
	}
	h1 {
		font-size: 2rem;
	}
	.search {
		flex-wrap: wrap;
		gap: 6px;
		max-width: 100%;
	}
	.statuses {
		display: flex;
		flex-wrap: wrap;
		gap: 6px;
		margin-block: 0.6rem;
	}
	.catalog-controls,
	.layout-options {
		display: flex;
		align-items: center;
		flex-wrap: wrap;
		gap: 6px;
	}
	.layout-options {
		margin-inline-start: auto;
		gap: 2px;
		border: 1px solid var(--line);
		background: var(--paper);
		padding: 2px;
	}
	.layout-options .action {
		gap: 6px;
	}
	.layout-options .action[aria-pressed='true'] {
		box-shadow: inset 0 -2px 0 var(--accent);
	}
	.catalog-controls :global(svg),
	.record-title svg {
		flex: none;
	}
	.statuses button {
		min-block-size: 44px;
	}
	.status-count {
		font-variant-numeric: tabular-nums;
	}
	.status-help,
	.parent {
		color: var(--muted);
		font-size: 0.8rem;
	}
	.parent {
		display: block;
		font-weight: 400;
	}
	.empty {
		padding-block: 1rem;
	}
	.empty p {
		margin-block: 0.5rem;
	}
	label {
		background: var(--surface);
		border: 1px solid var(--line);
		padding: 10px 12px;
		min-width: 0;
	}
	input {
		border: none;
		background: none;
		width: 100%;
	}
	.action[aria-pressed='true'] {
		background: var(--ink);
		color: var(--surface);
	}
	article {
		border-bottom: 1px solid var(--line);
		min-inline-size: 0;
	}
	.entry-heading {
		gap: 3px;
	}
	article:hover,
	.preview {
		background: var(--surface);
	}
	.record {
		flex: 1;
		padding: 13px 10px 13px 0;
		min-width: 0;
		text-decoration: none;
	}
	.record:hover strong {
		text-decoration: underline;
	}
	.digits {
		max-width: 7rem;
		overflow-wrap: anywhere;
		color: var(--muted);
	}
	.record .digits {
		min-width: 4rem;
	}
	strong {
		font-size: 0.96rem;
		overflow-wrap: anywhere;
		flex: 1;
		min-width: 0;
	}
	.record-title {
		display: flex;
		align-items: baseline;
		flex-wrap: wrap;
		column-gap: 6px;
		line-height: 1.4;
	}
	.record-title > span {
		min-width: 0;
	}
	.record-title svg {
		align-self: center;
		color: var(--warn);
	}
	.role {
		display: flex;
		flex-wrap: wrap;
		gap: 4px 8px;
		align-items: center;
		justify-content: flex-end;
		font-size: 0.78rem;
		color: var(--muted);
	}
	.milestone {
		color: var(--ink);
		border-inline-start: 2px solid currentColor;
		padding-inline-start: 5px;
	}
	.access {
		white-space: nowrap;
	}
	.preview {
		padding: 10px 18px;
		font-size: 0.875rem;
		overflow-wrap: anywhere;
	}
	.preview p {
		font-size: 0.82rem;
		margin: 6px 0;
		color: var(--muted);
	}
	.preview a {
		display: block;
		padding: 9px 0;
	}
	.preview .station-link {
		border-block-start: 1px solid var(--line);
		font-weight: 600;
		min-height: 44px;
	}
	@media screen and (min-width: 800px) {
		.catalog:not(.compact) {
			padding-inline: clamp(24px, 3.2vw, 56px);
		}
		.catalog:not(.compact, .long) {
			padding-block-start: clamp(20px, 3.2vw, 46px);
		}
		.catalog:not(.compact) header {
			min-height: 56px;
			align-items: center;
			padding-block-end: 10px;
		}
		.long header {
			margin-block-start: clamp(20px, 3.2vw, 46px);
		}
		.catalog:not(.compact) h1 {
			display: flex;
			align-items: baseline;
			gap: 12px;
			letter-spacing: -0.035em;
		}
		.catalog:not(.compact) h1 .digits {
			max-width: none;
			font-size: 0.78rem;
			font-weight: 500;
			letter-spacing: 0;
			white-space: nowrap;
		}
		.catalog:not(.compact) .search label,
		.catalog:not(.compact) .search .action,
		.catalog:not(.compact) .statuses .action {
			box-sizing: border-box;
			min-block-size: 40px;
		}
		.catalog:not(.compact) .search .primary {
			font-size: 0.9rem;
		}
		.catalog:not(.compact) .search label {
			padding-block: 8px;
		}
		.catalog:not(.compact) .catalog-controls {
			justify-content: space-between;
			gap: 6px 12px;
			margin-block: 10px;
		}
		.catalog:not(.compact) .statuses {
			margin: 0;
		}
		.statuses .action:not([aria-pressed='true']) .status-count {
			color: var(--muted);
		}
		.status-help {
			margin-block: 8px 12px;
		}
		.catalog:not(.compact, .cards) .entry-heading {
			display: grid;
			grid-template-columns: 36px minmax(0, 1fr) 36px;
			min-block-size: 48px;
		}
		.catalog:not(.compact, .cards) .record {
			display: grid;
			grid-template-columns: clamp(5.5ch, 9cqw, 8rem) minmax(0, 1fr) auto 16px;
			align-items: center;
			padding-block: 9px;
		}
		.catalog:not(.compact, .cards) .record .digits {
			min-width: 0;
		}
		.catalog:not(.compact, .cards) .role {
			max-width: min(28cqw, 19rem);
		}
		.catalog:not(.compact) .milestone {
			display: inline-flex;
			align-items: center;
			gap: 5px;
			border-inline-start: 0;
			padding: 2px 6px;
			background: color-mix(in srgb, var(--success) 10%, var(--surface));
			color: var(--success);
			white-space: nowrap;
		}
		.catalog:not(.compact) .milestone.archived {
			background: var(--dim);
			color: var(--muted);
		}
		.catalog:not(.compact) .milestone::before {
			content: '';
			inline-size: 5px;
			block-size: 5px;
			border-radius: 50%;
			background: currentColor;
			box-shadow: 0 0 0 2px color-mix(in srgb, currentColor 20%, transparent);
		}
		.preview a {
			display: flex;
			align-items: center;
			gap: 8px;
		}
		.preview a :global(svg) {
			flex: none;
		}
	}

	.cards .catalog-entries {
		display: grid;
		grid-template-columns: repeat(auto-fill, minmax(min(100%, 238px), 1fr));
		align-items: start;
		gap: 12px;
		margin-block-start: 12px;
	}
	.cards article {
		position: relative;
		border: 1px solid var(--line);
		background: var(--surface);
		border-radius: 3px;
		contain-intrinsic-block-size: auto 178px;
	}
	.cards article:focus-within,
	.cards article:hover {
		border-color: var(--muted);
	}
	.card-banner {
		display: block;
		position: relative;
		grid-column: 1 / -1;
		block-size: 56px;
		margin-inline: -12px;
		border-block-end: 1px solid var(--line);
		background:
			linear-gradient(90deg, var(--project-color, var(--line)) 3px, transparent 3px),
			repeating-linear-gradient(
				115deg,
				transparent 0 9px,
				color-mix(in srgb, var(--muted) 7%, transparent) 9px 10px
			),
			linear-gradient(
				100deg,
				color-mix(in srgb, var(--project-color, var(--blue)) 9%, var(--surface)),
				var(--paper)
			);
	}
	.card-cover {
		position: absolute;
		inset: 0 0 0 3px;
		overflow: hidden;
	}
	.cards .entry-heading {
		position: relative;
	}
	.cards .record {
		display: grid;
		grid-template-columns: minmax(0, 1fr) 16px;
		grid-template-rows: 56px auto minmax(2.6rem, 1fr) auto;
		align-items: start;
		gap: 7px 8px;
		min-height: 176px;
		padding: 0 12px 12px;
	}
	.cards .record > .digits {
		grid-column: 1 / -1;
		max-width: none;
		min-width: 0;
		padding-inline-end: 70px;
		font-size: 0.73rem;
	}
	.cards .record strong {
		grid-column: 1 / -1;
		font-size: 1rem;
	}
	.cards .record-title {
		line-height: 1.3;
	}
	.cards .parent {
		margin-block-start: 4px;
	}
	.cards .role {
		grid-column: 1;
		justify-content: flex-start;
		gap: 4px 6px;
	}
	.cards .record::after {
		grid-column: 2;
		color: var(--muted);
		align-self: center;
	}
	.cards .expand,
	.cards .revise {
		position: absolute;
		inset-block-start: 56px;
		inset-inline-end: 2px;
		z-index: 1;
		min-inline-size: 32px;
		min-block-size: 32px;
	}
	.cards .entry-heading:has(.revise) .expand {
		inset-inline-end: 35px;
	}
	.cards .preview {
		border-block-start: 1px solid var(--line);
		background: var(--paper);
		padding-inline: 12px;
	}
	@media (forced-colors: active) {
		.layout-options .action[aria-pressed='true'] {
			outline: 1px solid Highlight;
			outline-offset: -2px;
		}
	}
	@container library (max-width:440px) {
		.catalog:not(.cards) .record {
			display: grid;
			grid-template-columns: minmax(0, 1fr) minmax(0, auto) auto;
			gap: 4px 8px;
			padding: 10px 6px;
		}
		.catalog:not(.cards) .record strong {
			grid-area: 1 / 1 / 2 / 3;
		}
		.catalog:not(.cards) .record .digits {
			grid-area: 2/1/3/2;
			min-width: 0;
		}
		.catalog:not(.cards) .record .role {
			grid-area: 2/2/3/4;
		}
	}
</style>
