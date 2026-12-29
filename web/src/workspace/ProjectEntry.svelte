<script lang="ts">
	import { localize } from '../i18n/messages.svelte'
	import { openView } from '../core/viewLoader'
	import { untrack } from 'svelte'
	import { ArrowUpRight, ArrowLeft, Pencil, CornerDownRight, Archive, ArchiveRestore } from '@lucide/svelte'
	import type { Session } from '../core/session'
	import type { Project, Lang } from '../board/types'
	import { projectURL, type Navigation } from '../core/navigation.svelte'
	import { type EntryAction, allowed } from '../core/projectEntry'
	import Issue from '../shell/Issue.svelte'
	import ProjectForm from './ProjectForm.svelte'
	import Document from '../editor/Document.svelte'
	let {
		session,
		lang,
		nav,
		projects,
		project,
		action,
		expected,
	}: {
		session: Session
		lang: Lang
		nav: Navigation
		projects: Project[]
		project?: Project
		action: EntryAction
		expected: number | null
	} = $props()
	let zh = $derived(lang === 'zh-CN')
	let access = $derived(allowed(action, project, !!session.guest, expected))
	let parent = $derived(
		project?.parent_project_id ? projects.find((p) => p.id === project?.parent_project_id) : undefined,
	)
	let children = $derived(project ? projects.filter((p) => p.parent_project_id === project?.id) : [])
	let path = $derived('/projects/' + project?.id)
	const here = untrack(() => nav.url.href)
	function close(created?: Project) {
		// Copy and removal may navigate to the new project or project index
		// during the same event. Do not insert a second history entry.
		queueMicrotask(() => {
			if (session.signal.aborted || nav.url.href !== here) return
			const target = created ?? project
			nav.go(
				!target ? '/projects' : target.id === project?.id ? path : projectURL(target, session.user.settings),
				true,
			)
		})
	}
	function date(raw: string | undefined) {
		if (!raw || !Number.isFinite(Date.parse(raw))) return '—'
		return new Date(raw).toLocaleDateString(lang, { dateStyle: 'long' })
	}
	function link(event: MouseEvent & { currentTarget: HTMLAnchorElement }) {
		if (event.altKey || event.metaKey || event.ctrlKey || event.shiftKey || event.button !== 0) return
		event.preventDefault()
		nav.go(event.currentTarget.href)
	}
</script>

{#if !access}
	<div class="stage">
		<p>
			{zh
				? '找不到项目，或你没有权限进行此操作。'
				: 'Project not found or you lack permission for this action.'}
		</p>
		<a class="action solid" href="/projects" onclick={link}>
			{localize('project.projects', zh ? '项目列表' : 'Projects')}
		</a>
	</div>
{:else}
	<div class="entry">
		<header>
			<a href="/projects" class="action" onclick={link}>
				<ArrowLeft size={17} />{localize('project.projects', zh ? '项目列表' : 'Projects')}
			</a>
			{#if project}
				<a href={path} class="action solid" onclick={link}>
					{zh ? '打开项目' : 'Open project'}
					<ArrowUpRight size={16} />
				</a>
			{/if}
		</header>
		{#if project}
			<section>
				<div class="file">
					<small>AST / PROJECT · {String(project.id).padStart(4, '0')}</small>
					{#if project.identifier}<b>{project.identifier}</b>{/if}
				</div>
				<h1>{project.title}</h1>
				<div class="meta">
					<span>
						{project.is_archived
							? localize('project.archived', zh
								? '已归档'
								: 'Archived')
							: project.is_completed
								? zh
									? '已完成'
									: 'Completed'
								: zh
									? '进行中'
									: 'Active'}
					</span>
					<span>{localize('misc.created', zh ? '创建于' : 'Created')} {date(project.created)}</span>
					<span>
						{localize('task.attributes.updated', zh ? '更新于' : 'Updated')}
						{date(project.updated)}
					</span>
					{#if parent}<a href={'/projects/' + parent.id + '/info'} onclick={link}>
							{localize('project.parent', zh ? '上级项目' : 'Parent')} · {parent.title}
						</a>{/if}
				</div>
				<h2>{localize('project.edit.description', zh ? '项目说明' : 'Description')}</h2>
				{#if project.description}<Document html={project.description} />{:else}
					<p class="empty">
						{localize(
							'project.noDescriptionAvailable',
							zh ? '还没有添加项目说明。' : 'This project has no description yet.',
						)}
					</p>
				{/if}
				{#if children.length}
					<h2>{zh ? '子项目' : 'Subprojects'} <small>{children.length}</small></h2>
					{#each children as child (child.id)}
						<a class="child" href={'/projects/' + child.id + '/info'} onclick={link}>
							<CornerDownRight size={16} /><span>{child.title}</span><ArrowUpRight size={16} />
						</a>
					{/each}
				{/if}
				<footer>
					{#if !project.is_archived && (project.max_permission ?? 0) >= 1}
						<a class="action" href={path + '/settings/edit'} onclick={link}>
							<Pencil size={16} />{localize('project.edit.header', zh ? '编辑项目' : 'Edit project')}
						</a>
						<a class="action" href={path + '/new'} onclick={link}>
							<CornerDownRight size={16} />{zh ? '新建子项目' : 'New subproject'}
						</a>
					{/if}
					{#if project.max_permission === 2}
						<a class="action" href={path + '/settings/archive'} onclick={link}>
							{#if project.is_archived}<ArchiveRestore size={16} />{zh
									? '恢复项目'
									: 'Restore project'}{:else}<Archive size={16} />{localize(
									'project.archive.archive',
									zh ? '归档项目' : 'Archive project',
								)}{/if}
						</a>
					{/if}
				</footer>
			</section>
		{/if}
	</div>
	{#if action === 'new'}
		<ProjectForm {session} {lang} {nav} {projects} initialParent={expected ?? 0} {close} />
	{:else if project && (action === 'edit' || action === 'archive')}
		<ProjectForm
			{session}
			{lang}
			{nav}
			{projects}
			current={project}
			startArchive={action === 'archive'}
			{close}
		/>
	{:else if project && action === 'duplicate'}
		{#await openView('workspace/CopyProject', () => import('./CopyProject.svelte')) then copy}
			<copy.default {session} {lang} {nav} {project} close={() => close()} />
		{:catch error}<Issue {lang} {error} />{/await}
	{:else if project?.id && action === 'delete'}
		{#await openView('shell/RemoveProject', () => import('../shell/RemoveProject.svelte')) then remove}
			<remove.default {session} {lang} {nav} id={project.id} close={() => close()} />
		{:catch error}<Issue {lang} {error} />{/await}
	{/if}
{/if}

<style>
	.entry {
		flex: 1;
		overflow: auto;
		min-width: 0;
		padding: clamp(10px, 2.4vw, 36px);
		background-image: linear-gradient(90deg, var(--line) 0.5px, transparent 0.5px);
		background-size: 36px 100%;
	}
	header,
	section {
		max-width: 920px;
		margin: auto;
	}
	header,
	footer,
	.file,
	.child,
	.meta {
		display: flex;
		align-items: center;
		gap: 8px;
		flex-wrap: wrap;
	}
	header,
	.file {
		justify-content: space-between;
	}
	section {
		border: 1px solid var(--ink);
		border-top-width: 4px;
		padding: clamp(14px, 3vw, 32px);
		background: var(--surface);
		margin-top: 16px;
		box-shadow: 4px 4px var(--ink);
		overflow-wrap: anywhere;
	}
	.file {
		color: var(--muted);
		font: 500 0.9rem var(--mono);
	}
	b {
		color: var(--hot);
		background: var(--accent);
		padding: 4px 8px;
	}
	h1 {
		font: 740 clamp(1.42rem, 3vw, 2.8rem)/1.3 var(--display);
		margin: 12px 0;
	}
	h2 {
		font: 680 1.04rem/1.35 var(--display);
		margin: 22px 0 8px;
	}
	.meta,
	.empty {
		color: var(--muted);
		font-size: 0.875rem;
		line-height: 1.55;
	}
	.meta {
		padding-bottom: 18px;
		border-bottom: 1px solid var(--line);
		column-gap: 19px;
	}
	.meta a {
		color: var(--blue);
	}
	.child {
		border-bottom: 1px solid var(--line);
		min-height: 44px;
		text-decoration: none;
	}
	.child:hover {
		color: var(--blue);
		background: var(--paper);
	}
	.child span {
		flex: 1;
		min-width: 0;
	}
	footer:not(:empty) {
		border-top: 1px solid var(--ink);
		padding-top: 16px;
		margin-top: 22px;
	}
	@media (max-width: 600px) {
		.action {
			min-height: 44px;
		}
	}
</style>
