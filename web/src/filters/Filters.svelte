<script lang="ts">
	import ProjectView from '../workspace/Project.svelte'
	import { tick, untrack } from 'svelte'
	import {
		ArrowLeft,
		Plus,
		ChevronRight,
		Star,
		Search,
		SlidersHorizontal,
		LayoutList,
		Trash2,
		LockKeyhole,
	} from '@lucide/svelte'
	import type { Session } from '../core/session'
	import type { Navigation } from '../core/navigation.svelte'
	import type { Lang, Project } from '../board/types'
	import { defaultView } from '../settings/preferred'
	import { projectURL } from '../core/navigation.svelte'
	import { openView } from '../core/viewLoader'
	import Issue from '../shell/Issue.svelte'
	import ModuleIssue from '../shell/ModuleIssue.svelte'
	import Editor from './Editor.svelte'
	import { read } from './api'
	import { favoriteActions } from './favorites.svelte'
	import { listing } from './model'
	import { scopeFor } from './access'
	import './style.css'
	let {
		session,
		lang,
		nav,
		projects,
		masked = $bindable(false),
	}: { session: Session; lang: Lang; nav: Navigation; projects: Project[]; masked?: boolean } = $props()
	let zh = $derived(lang === 'zh-CN')
	let route = $derived(nav.current)
	let path = $derived(nav.url.pathname.replace(/\/$/, ''))
	let edit = $derived(path.endsWith('/edit'))
	let remove = $derived(path.endsWith('/delete'))
	let layouts = $derived(path.endsWith('/settings/views'))
	let create = $derived(path === '/filters/new')
	let term = $state('')
	const favorites = untrack(() => favoriteActions(session))
	let list = $derived(listing(projects, term).filter((row) => favorites.visible(row.id)))
	let problem = $derived(favorites.message(zh))
	let failedControl: HTMLButtonElement | undefined
	let target = $derived(projects.find((p) => p.id === route.project && p.id! < -1))
	// The collection can never be a destination for creating or transferring tasks.
	let project = $derived(target ? { ...target, max_permission: 0 as const } : undefined)
	let selected = $derived(
		route.view
			? project?.views?.find((v) => v.id === route.view)
			: defaultView(project, session.user.settings),
	)
	const saved = read(
		untrack(() => session),
		() => route.project,
	)
	let scope = $derived(
		!session.guest && target?.id && saved.isSuccess
			? scopeFor(target.id, session.user.id!, projects, saved.data)
			: undefined,
	)
	// Managing this private filter's views never upgrades access to tasks from its source projects.
	let layoutProject = $derived(target && scope ? { ...target, max_permission: 2 as const } : undefined)
	let view = $derived(
		selected && {
			...selected,
			filter: {
				...selected.filter,
				sort_by: saved.data?.filters?.sort_by,
				order_by: saved.data?.filters?.order_by,
			},
		},
	)
	const index = '/filters'
	function manage(id: number, action = 'edit') {
		nav.go('/projects/' + id + '/settings/' + action)
	}
	function manageViews() {
		if (!layoutProject) return
		const viewId = view?.id
		nav.go('/projects/' + layoutProject.id + '/settings/views' + (viewId ? '?view=' + viewId : ''))
	}
	async function favorite(project: Project, trigger: HTMLButtonElement) {
		const id = project.id!
		if (favorites.disabled(id)) return
		const focused = document.activeElement === trigger
		if (!(await favorites.toggle(project)) && !session.signal.aborted) failedControl = trigger
		await tick()
		if (focused && trigger.isConnected && document.activeElement === document.body)
			trigger.focus({ preventScroll: true })
	}
	async function refresh(trigger: HTMLButtonElement) {
		const focus = document.activeElement === trigger ? failedControl : undefined
		if (!(await favorites.refresh())) return
		failedControl = undefined
		await tick()
		if (focus?.isConnected && document.activeElement === document.body) focus.focus({ preventScroll: true })
	}
</script>

{#if create || edit || remove}
	{#if !create && saved.isError}
		<Issue {lang} error={saved.error} retry={() => saved.refetch()} />
	{:else if create || saved.data}
		{#key path}
			<Editor {session} {lang} {nav} {remove} {projects} old={create ? undefined : saved.data} />
		{/key}
	{:else}
		<div class="stage" role="status">{zh ? '正在读取条件…' : 'Opening rule…'}</div>
	{/if}
{:else if layouts}
	{#if saved.isError}
		<Issue {lang} error={saved.error} retry={() => saved.refetch()} />
	{:else if saved.isPending}
		<div class="stage" role="status">{zh ? '正在读取筛选…' : 'Opening filter…'}</div>
	{:else if layoutProject}
		{#key layoutProject.id}
			{#await openView('views/Layouts', () => import('../views/Layouts.svelte'))}
				<div class="stage" role="status">{zh ? '正在打开视图…' : 'Opening views…'}</div>
			{:then page}
				<page.default project={layoutProject} {lang} {session} {nav} bind:masked />
			{:catch}
				<ModuleIssue {zh} {nav} />
			{/await}
		{/key}
	{:else}
		<Issue {lang}>{zh ? '找不到这个筛选。' : 'Filter not found.'}</Issue>
	{/if}
{:else if route.project}
	{#if !masked}
		<nav class="filter-belt" aria-label={zh ? '筛选管理' : 'Filter actions'}>
			<button class="action" onclick={() => nav.go(index)}>
				<ArrowLeft size={15} />{zh ? '我的筛选' : 'Filters'}
			</button>
			{#if project}
				<span class="filter-lock"><LockKeyhole size={13} />{zh ? '仅自己可见' : 'Only you'}</span>
				<button class="action" onclick={() => manage(project!.id!)}>
					<SlidersHorizontal size={15} />{zh ? '编辑条件' : 'Edit filter'}
				</button>
				{#if layoutProject}<button class="action" onclick={manageViews}>
						<LayoutList size={15} />{zh ? '管理视图' : 'Manage views'}
					</button>{/if}
			{/if}
		</nav>
	{/if}
	{#if saved.isError}
		<Issue {lang} error={saved.error} retry={() => saved.refetch()} />
	{:else if saved.isPending}
		<div class="stage" role="status">{zh ? '正在读取条件…' : 'Opening rule…'}</div>
	{:else if project && view}
		{#key project.id + ':' + view.id + ':' + project.updated}
			<ProjectView {project} {scope} {view} {session} {lang} {nav} bind:masked />
		{/key}
	{:else}
		<Issue {lang}>{zh ? '找不到这个筛选或视图。' : 'Filter or view not found.'}</Issue>
	{/if}
{:else}
	<section class="filter-bay">
		<div class="filter-paper">
			<header>
				<div>
					<small>AST / 04 · SMART VIEWS</small>
					<h1>{zh ? '我的筛选' : 'Saved filters'}</h1>
					<p>
						{zh
							? '把不同项目的任务放在一起看。只有你能看到这些筛选条件。'
							: 'See tasks from multiple projects together. Your filters are private.'}
					</p>
				</div>
				<button class="action solid" onclick={() => nav.go('/filters/new')}>
					<Plus size={16} />{zh ? '新建筛选' : 'New filter'}
				</button>
			</header>
			<div class="filter-find">
				<Search size={17} /><input
					type="search"
					aria-label={zh ? '搜索筛选名称' : 'Search filters'}
					placeholder={zh ? '按名称查找' : 'Find a filter'}
					bind:value={term}
				/>
				<output>{String(list.length).padStart(2, '0')}</output>
			</div>
			{#if problem}<div class="filter-error" role="alert">
					<p>{problem}</p>
					<button
						class="action"
						disabled={!!favorites.busy || favorites.reloading}
						onclick={(event) => refresh(event.currentTarget)}
					>
						{zh ? '刷新筛选' : 'Refresh filters'}
					</button>
				</div>{/if}
			{#each list as p (p.id)}
				<article>
					<button
						class="icon-key filter-favorite"
						aria-label={(zh ? '收藏筛选 · ' : 'Favorite filter · ') + p.title}
						aria-pressed={!!p.is_favorite}
						aria-disabled={favorites.disabled(p.id!)}
						aria-busy={favorites.busy === p.id}
						onclick={(event) => favorite(p, event.currentTarget)}
					>
						<Star size={18} fill={p.is_favorite ? 'currentColor' : 'none'} />
					</button>
					<button class="filter-title" onclick={() => nav.go(projectURL(p, session.user.settings))}>
						<strong>{p.title}</strong>
						<ChevronRight size={17} />
					</button>
					<button
						class="action"
						aria-label={(zh ? '编辑 ' : 'Edit ') + p.title}
						onclick={() => manage(p.id!)}
					>
						<SlidersHorizontal size={16} />
					</button>
					<button
						class="action"
						aria-label={(zh ? '删除 ' : 'Delete ') + p.title}
						onclick={() => manage(p.id!, 'delete')}
					>
						<Trash2 size={16} />
					</button>
				</article>
			{:else}<p>
					{term
						? zh
							? '没有匹配项。'
							: 'No matches.'
						: zh
							? '试试创建「今天截止」或「分给我的」。'
							: 'Start with Due today or Assigned to me.'}
				</p>{/each}
		</div>
	</section>
{/if}
