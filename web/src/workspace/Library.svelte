<script lang="ts">
	import {
		Archive,
		Plus,
		Pencil,
		ArrowUpRight,
		Search,
		Star,
		ChevronRight,
		ChevronDown,
	} from '@lucide/svelte'
	import { hasImage } from '../backdrops/model'
	import { recentProjects } from '../settings/preferred'
	import { projectURL, type Navigation } from '../core/navigation.svelte'
	import type { Lang, Project } from '../board/types'
	import { createQuery } from '@tanstack/svelte-query'
	import { projectTasksList } from '@sdk/sdk.gen'
	import type { Session } from '../core/session'
	import Issue from '../shell/Issue.svelte'
	import ProjectForm from './ProjectForm.svelte'
	let editing = $state.raw<Project | 'create'>()
	let {
		projects,
		lang,
		nav,
		compact = false,
		session,
	}: { projects: Project[]; lang: Lang; nav: Navigation; compact?: boolean; session: Session } = $props()
	let text = $state(''),
		pinned = $state(false),
		archived = $state(false),
		preview = $state<number | null>(null)
	let zh = $derived(lang === 'zh-CN')
	let shown = $derived(
		projects.filter(
			(p) =>
				!!p.is_archived === archived &&
				(!pinned || p.is_favorite) &&
				[p.identifier, p.title].join(' ').toLowerCase().includes(text.trim().toLowerCase()),
		),
	)
	let latest = $derived(compact && !session.guest ? recentProjects(session.user, projects) : [])
	let recent = $state(false)
	let rows = $derived(
		compact
			? recent && latest.length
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
	function link(e: MouseEvent, url: string) {
		if (e.ctrlKey || e.altKey || e.metaKey || e.shiftKey) return
		e.preventDefault()
		nav.go(url)
	}
</script>

<section class={{ compact }}>
	{#if compact}
		<header>
			<h2>{recent && latest.length ? (zh ? '最近查看' : 'Recent') : zh ? '项目索引' : 'Project index'}</h2>
			{#if latest.length}
				<button class="action" onclick={() => (recent = !recent)}>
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
			<h1>{zh ? '项目' : 'Projects'} <span class="digits">{shown.length} / {projects.length}</span></h1>
			<div class="search">
				<button class="action primary" onclick={() => (editing = 'create')}>
					<Plus size={18} />{zh ? '新建项目' : 'New project'}
				</button>
				<label>
					<Search size={16} /><input
						type="search"
						bind:value={text}
						placeholder={zh ? '搜索项目名或编号' : 'Search name or ID'}
						aria-label={zh ? '搜索项目' : 'Search projects'}
					/>
				</label>
				<button
					class="action"
					aria-pressed={archived}
					onclick={() => {
						archived = !archived
						preview = null
					}}
				>
					<Archive size={16} />{zh ? '已归档' : 'Archived'}
				</button>
				<button class="action" aria-pressed={pinned} onclick={() => (pinned = !pinned)}>
					<Star size={16} />{zh ? '仅收藏' : 'Favorites'}
				</button>
			</div>
		</header>
	{/if}
	{#if !compact && !rows.length}
		<p>
			{text || pinned
				? zh
					? '没有符合筛选条件的项目。'
					: 'No projects match these filters.'
				: archived
					? zh
						? '还没有归档的项目。'
						: 'No archived projects.'
					: zh
						? '创建一个项目，开始安排任务。'
						: 'Create a project to plan your tasks.'}
		</p>
	{/if}
	{#each rows as p (p.id)}
		{const open = $derived(preview === p.id)}
		<article>
			<button
				class="icon-key"
				aria-label={(zh ? '预览 ' : 'Preview ') + p.title}
				onclick={() => (preview = open ? null : p.id!)}
				aria-expanded={open}
			>
				{#if open}<ChevronDown size={17} />{:else}<ChevronRight size={17} />{/if}
			</button>
			<a
				class="record"
				href={projectURL(p, session.user.settings)}
				onclick={(e) => link(e, projectURL(p, session.user.settings))}
			>
				<span class="digits">{p.identifier || '#' + p.id}</span>
				<strong>
					{p.title}{#if session.user.settings?.default_project_id === p.id}<small class="primary">
							{zh ? '默认' : 'Default'}
						</small>{/if}{#if p.is_favorite}
						<Star size={13} fill="currentColor" />{/if}
				</strong>
				<span class="role">
					{#if p.is_completed}<span class="milestone">{zh ? '已完成' : 'Completed'}</span>{/if}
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
				<ArrowUpRight size={17} />
			</a>
			{#if !compact && (p.max_permission ?? 0) >= (p.is_archived ? 2 : 1)}
				<button
					class="icon-key"
					aria-label={(p.is_archived ? (zh ? '恢复 ' : 'Restore ') : zh ? '编辑 ' : 'Edit ') + p.title}
					onclick={() => (editing = p)}
				>
					<Pencil size={16} />
				</button>
			{/if}
		</article>
		{#if open}
			<div class="preview">
				{#if hasImage(p) && !session.guest}
					<div class="cover">
						{#await import('../backdrops/Picture.svelte') then picture}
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
				{:else}<p>{zh ? '正在读取任务…' : 'Loading tasks…'}</p>{/if}
			</div>
		{/if}
	{:else}
		<div class="stage">
			{projects.length
				? zh
					? '没有匹配的项目'
					: 'No matching projects'
				: zh
					? '还没有可访问的项目'
					: 'No projects available'}
		</div>
	{/each}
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
	.primary {
		font-size: 0.72rem;
		color: var(--blue);
		font-weight: 550;
		margin-inline-start: 6px;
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

	section {
		min-width: 0;
		container: library/inline-size;
	}
	section:not(.compact) {
		padding: clamp(16px, 4vw, 70px);
		overflow: auto;
		flex: 1;
	}
	header,
	article,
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
	@container library (max-width:440px) {
		.record {
			display: grid;
			grid-template-columns: minmax(0, 1fr) minmax(0, auto) auto;
			gap: 4px 8px;
			padding: 10px 6px;
		}
		.record strong {
			grid-area: 1 / 1 / 2 / 3;
		}
		.record .digits {
			grid-area: 2/1/3/2;
			min-width: 0;
		}
		.record .role {
			grid-area: 2/2/3/4;
		}
	}
</style>
