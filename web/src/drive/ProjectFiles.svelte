<script lang="ts">
	import { createQuery } from '@tanstack/svelte-query'
	import { ArrowUpRight, Boxes, ChevronLeft, Download, Link2, RefreshCw, Search, X } from '@lucide/svelte'
	import { onDestroy } from 'svelte'
	import type { Navigation } from '../core/navigation.svelte'
	import type { Session } from '../core/session'
	import { projectIndex } from '../core/projects'
	import type { Lang, Task } from '../board/types'
	import { zoneFor } from '../history/dates'
	import { boundedText, criteria, explain, failure, fileTypes, formatDate, pageSize, pathFor, positive, size, type Filter } from './model'
	import { projectFiles, receive, reuse, type SharedFile } from './projectFiles'
	import ProjectThumb from './ProjectThumb.svelte'
	import DriveTabs from './DriveTabs.svelte'
	import Modal from './Modal.svelte'
	import TypeSelect from './TypeSelect.svelte'
	import ReuseFile from './ReuseFile.svelte'
	import Pager from './Pager.svelte'
	import './controls.css'

	let { nav, session, lang, target, close, added }: {
		nav?: Navigation
		session: Session
		lang: Lang
		target?: Task
		close?: () => void
		added?: () => void
	} = $props()
	const zh = $derived(lang === 'zh-CN')
	const title = $derived(target ? (zh ? '复用项目文件' : 'Reuse a project file') : (zh ? '项目文件' : 'Project files'))
	const zone = $derived(zoneFor(session.user.settings?.timezone))
	const empty: Filter = { ...criteria(new URLSearchParams()), mode: 'team' }
	let local = $state.raw(empty)
	const filter = $derived(target ? { ...local, project: target.project_id } : nav ? criteria(nav.url.searchParams) : empty)
	const invalid = $derived(target ? !positive(target.project_id) : !!(
		(nav?.url.searchParams.has('project') && !filter.project) || (nav?.url.searchParams.has('file') && (!filter.project || !filter.file))
	))
	const projects = createQuery(() => ({ ...projectIndex(session), enabled: !target && !invalid }))
	const request = createQuery(() => ({ ...projectFiles(session, filter), enabled: !invalid }))
	const rows = $derived(request.isError || invalid ? [] : request.data?.files ?? [])
	const count = $derived(request.data?.total ?? 0)
	const pages = $derived(Math.max(1, Math.ceil(count / pageSize)))
	const lifetime = new AbortController()
	let sheet = $state<HTMLDivElement>()
	let draft = $derived(filter.search)
	let composing = $state(false), busy = $state(false), read = $state(0), progress = $state('')
	let selected = $state.raw<SharedFile>()
	let receipt = $state.raw<{ task: number; file: number; name: string }>()
	let message = $state(''), problem = $state('')
	let timer: ReturnType<typeof setTimeout>
	onDestroy(() => {
		clearTimeout(timer)
		lifetime.abort()
	})
	$effect(() => {
		// A browser back or spoken command also changes the collection.
		const current = filter
		draft = current.search
		selected = undefined
		receipt = undefined
		problem = message = ''
		if (sheet) sheet.scrollTop = 0
		return () => clearTimeout(timer)
	})
	function apply(changes: Partial<Filter>, push = false) {
		clearTimeout(timer)
		const next = { ...filter, page: 1, search: draft.trim(), ...changes }
		if (nav) nav.go(pathFor(next), !push)
		else local = next
	}
	function lookup(text: string) {
		clearTimeout(timer)
		draft = boundedText(text, 255)
		if (!composing) timer = setTimeout(() => apply({ search: draft.trim() }), 240)
	}
	function existing(row: SharedFile) {
		return target?.id === row.task_id || target?.attachments?.some((a) => a.file?.id === row.file.id)
	}
	function taskLink(id: number, file: number) {
		nav?.go('/tasks/' + id + '#file-' + file)
	}
	function attached(task: Task, row: SharedFile) {
		selected = undefined
		if (target) added?.()
		else if (positive(task.id)) {
			problem = message = ''
			receipt = { task: task.id, file: row.file.id, name: row.file.name }
		}
	}
	async function use(row: SharedFile) {
		if (busy || !row.can_reuse || existing(row)) return
		if (!target) {
			selected = row
			return
		}
		busy = true
		problem = message = ''
		try {
			const task = target
			await reuse(session, row, task, lifetime.signal)
			if (!lifetime.signal.aborted && target?.id === task.id) attached(task, row)
		} catch (error) {
			if (!lifetime.signal.aborted) {
				problem = explain(failure(error, true), lang)
				void request.refetch()
			}
		} finally { busy = false }
	}
	async function download(row: SharedFile) {
		if (busy) return
		busy = true
		read = row.attachment_id
		progress = message = problem = ''
		receipt = undefined
		try {
			const status = await receive(session, row, lifetime.signal, (completed, total) => {
				progress = Math.floor(100 * completed / Math.max(1, total)) + '%'
			})
			if (status === 'saved') message = zh ? '文件已保存。' : 'File saved.'
			if (status === 'browser') message = zh ? '已交给浏览器下载。' : 'Download sent to your browser.'
		} catch (error) {
			if (!lifetime.signal.aborted) {
				problem = explain(failure(error), lang)
				void request.refetch()
			}
		} finally {
			read = 0
			busy = false
		}
	}
</script>

{#snippet library()}
	<div class="drive-ui library" role="region" aria-label={title} data-testid="project-library">
		<header>
			<div class="mast">
				<div>
					<small class="digits">A / 06 <i></i> PROJECT FILES</small>
					<h1>{title}</h1>
				</div>
				{#if target}
					<strong>#{target.id} · <bdi>{target.title}</bdi></strong>
					<button class="icon-key" aria-label={zh ? '关闭' : 'Close'} disabled={busy} onclick={close}><X size={20}/></button>
				{:else}
					<p class="hint">{zh ? '按项目汇总任务附件。查看和下载随项目权限变化，复用不占额外空间。' :
						'Task files follow project access. Reuse an original without storing another copy.'}</p>
				{/if}
			</div>
			{#if !target}
				<DriveTabs {zh} mode="team" disabled={busy} change={(mode) => nav?.go(pathFor({ ...empty, mode }))}/>
			{/if}
			<div class="filters">
				{#if filter.file || invalid}
					<button class="action frame" disabled={busy} onclick={() => apply({ file: undefined, project: invalid ? undefined : filter.project }, true)}>
						<ChevronLeft size={16}/>{zh ? '返回项目文件' : 'Back to project files'}
					</button>
					<span class="hint">{zh ? '文件在项目内的使用位置' : 'File locations in project'}</span>
				{:else}
					{#if !target}
						<select aria-label={zh ? '选择项目' : 'Choose project'} value={filter.project ?? 0}
							disabled={busy} onchange={(e) => apply({project: Number(e.currentTarget.value) || undefined})}>
							<option value={0}>{zh ? '全部可访问项目' : 'All accessible projects'}</option>
							{#if filter.project && !projects.data?.some((p) => p.id === filter.project)}
								<option value={filter.project}>#{filter.project}</option>
							{/if}
							{#each projects.data ?? [] as project (project.id)}
								{#if positive(project.id)}<option value={project.id}>{project.title} · #{project.id}</option>{/if}
							{/each}
						</select>
					{/if}
					<TypeSelect {zh} value={filter.type} disabled={busy} select={(type) => apply({ type })}/>
					<label class="search">
						<Search size={16} aria-hidden="true"/>
						<input type="search" aria-label={zh ? '搜索文件名' : 'Search files'} value={draft} disabled={busy}
							placeholder={zh ? '搜索文件名' : 'Search file names'} maxlength="510"
							oncompositionstart={() => { composing = true; clearTimeout(timer) }}
							oncompositionend={(e) => { composing = false; lookup(e.currentTarget.value) }}
							oninput={(e) => lookup(e.currentTarget.value)} />
					</label>
				{/if}
				<button class="icon-key" aria-label={zh ? '刷新项目文件' : 'Refresh project files'}
					disabled={busy || request.isFetching || invalid} onclick={() => { void request.refetch(); if (!target && projects.isError) void projects.refetch() }}>
					<RefreshCw size={17} />
				</button>
			</div>
		</header>
		{#if problem}<p class="notice critical" role="alert">{problem}</p>
		{:else if message}<p class="notice" role="status">{message}</p>
		{:else if receipt && !request.isError}
			<div class="receipt" role="status">
				<span>{zh ? '已附加' : 'Attached'} · <bdi>{receipt.name}</bdi></span>
				<button class="action" onclick={() => receipt && taskLink(receipt.task, receipt.file)}>
					{zh ? '查看任务' : 'Open task'} #{receipt.task}<ArrowUpRight size={16}/>
				</button>
			</div>
		{/if}
		<div class="sheet" bind:this={sheet} aria-busy={request.isFetching} data-testid="project-sheet">
			{#if invalid || request.isError}
				<div class="empty">
					<p role="alert">{invalid ? (zh ? '项目文件地址无效。' : 'Invalid project file link.') : explain(failure(request.error), lang)}</p>
					{#if !target}<button class="action frame" onclick={() => nav?.go('/drive?view=team', true)}>
						{zh ? '查看全部可访问项目' : 'Show all accessible projects'}
					</button>{/if}
				</div>
			{:else if request.isPending}
				<p class="empty" role="status">{zh ? '正在核对项目权限和任务附件…' : 'Checking project access and task files…'}</p>
			{:else}
				{#each rows as row (row.attachment_id)}
					<article data-shared={row.file.id} data-task={row.task_id}>
						<ProjectThumb {row} {session} />
						<div class="file">
							<h2><bdi>{row.file.name}</bdi></h2>
							<small>{fileTypes[row.file_type][zh ? 0 : 1]} · {size(row.file.size)} · {formatDate(row.attached, lang, zone)}</small>
						</div>
						<div class="context">
							{#if target}
								<span>{zh ? '来自任务' : 'From task'} #{row.task_id} · <bdi>{row.task_title}</bdi></span>
							{:else}
								<button class="source" onclick={() => nav?.go('/projects/' + row.project_id)}>
									<Boxes size={14}/><bdi>{row.project_title}</bdi>
								</button>
								<button class="source task" onclick={() => taskLink(row.task_id, row.file.id)}>
									<span>#{row.task_id}</span><bdi>{row.task_title}</bdi><ArrowUpRight size={13}/>
								</button>
							{/if}
							{#if row.occurrences > 1 && !filter.file}
								<button class="references" disabled={busy} onclick={() => apply({ project: row.project_id, file: row.file.id }, true)}>
									{zh ? '查看全部 ' + row.occurrences + ' 处引用' : 'All ' + row.occurrences + ' locations'}
								</button>
							{/if}
						</div>
						<div class="actions">
							<button class="action frame" disabled={busy} onclick={() => download(row)}
								aria-label={(zh ? '下载 ' : 'Download ') + row.file.name}>
								<Download size={15}/>
								{read === row.attachment_id ? progress || (zh ? '下载中…' : 'Downloading…') : (zh ? '下载' : 'Download')}
							</button>
							{#if row.can_reuse}
								<button class="action solid" disabled={busy || !!existing(row)} onclick={() => use(row)}
									aria-label={(zh ? '附加到任务 ' : 'Attach to task ') + row.file.name}>
									<Link2 size={15}/>
									{existing(row) ? (zh ? '已附加' : 'Attached') : target ? (zh ? '附加到此任务' : 'Attach here') :
										(zh ? '复用' : 'Reuse')}
								</button>
							{/if}
						</div>
					</article>
				{:else}
					<div class="empty">
						<Boxes size={30} aria-hidden="true"/>
						<p>{filter.search || filter.type || filter.file || filter.page > 1
							? (zh ? '没有匹配的附件。' : 'No matching attachments.')
							: (zh ? '还没有任务附件。把文件上传到任务后，项目成员就能在这里找到它。' :
								'No attachments yet. Add a file to a task to share it with project members here.')}</p>
						{#if filter.search || filter.type || filter.file || filter.page > 1}
							<button class="action frame" onclick={() => apply({ search: '', type: undefined, file: undefined })}>
								{zh ? '清除筛选' : 'Reset filters'}
							</button>
						{/if}
					</div>
				{/each}
			{/if}
		</div>
		<footer>
			<span>{zh ? (filter.file ? '使用位置' : '项目文件') : filter.file ? 'Locations' : 'Project files'} · {request.isError || invalid ? '—' : count}</span>
			{#if pages > 1 && !invalid && !request.isError}
				<Pager {zh} page={filter.page} {pages} disabled={busy || request.isFetching} go={(page) => apply({ page })}/>
			{/if}
		</footer>
	</div>
{/snippet}

{#if target && close}
	<Modal {lang} {title} locked={busy} {close} bodyOnly wide kicker="PROJECT FILES">
		{@render library()}
	</Modal>
{:else}
	{@render library()}
	{#if selected && !request.isError}
		<ReuseFile {session} {lang} file={selected} close={() => (selected = undefined)} attached={(task) => selected && attached(task, selected)}/>
	{/if}
{/if}

<style>
	.library {
		--edge: clamp(10px, 2.4cqw, 32px);
		container-type: inline-size;
		display: flex;
		flex: 1;
		flex-direction: column;
		min-width: 0;
		min-height: 0;
		background: var(--paper);
		color: var(--ink);
	}
	header, footer { padding-inline: var(--edge); background: var(--surface); }
	header { border-bottom: 1px solid var(--ink); }
	.mast, .filters, footer, .receipt, .actions, .search, .source {
		display: flex;
		align-items: center;
		gap: 8px;
		min-width: 0;
	}
	.mast { padding-block: clamp(10px, 1.65cqw, 22px) 8px; gap: 20px; }
	.mast small { display: flex; align-items: center; gap: 8px; font-size: .61rem; letter-spacing: .08em; }
	.mast i { width: 24px; height: 7px; background: repeating-linear-gradient(-55deg,var(--ink) 0 2px,transparent 2.5px 4px); }
	.mast p { max-width: 36rem; }
	.mast strong { min-width: 0; flex: 1; text-overflow: ellipsis; overflow: hidden; white-space: nowrap; }
	h1 { margin: 4px 0 0; font-weight: 780; font-size: clamp(1.13rem,2cqw,1.56rem); }
	.filters { padding-block: 9px; }
	.filters select { flex: 0 1 17rem; min-width: 0; text-overflow: ellipsis; }
	.search { flex: 1; position: relative; }
	.search :global(svg) { position: absolute; inset-inline-start: 10px; color: var(--muted); }
	.search input { padding-inline-start: 34px; min-width: 0; }
	.filters .icon-key { flex-shrink: 0; margin-inline-start: auto; }
	.sheet { flex: 1; min-height: 0; overflow: auto; overscroll-behavior: contain; padding: 12px var(--edge); }
	article {
		display: grid;
		align-items: center;
		grid-template-columns: auto minmax(0, 1.15fr) minmax(0, 1fr) auto;
		gap: clamp(10px,1.6cqw,22px);
		padding: 12px clamp(8px,1.3cqw,20px);
		background: var(--surface);
		border-bottom: 1px solid var(--line);
	}
	article:hover, article:focus-within { box-shadow: inset 3px 0 var(--blue); }
	h2 { font-size: .95rem; line-height: 1.45; font-weight: 680; margin: 0 0 3px; }
	h2, bdi, .context, .receipt { overflow-wrap: anywhere; min-width: 0; }
	.context { font-size: .82rem; display: grid; justify-items: start; gap: 2px; }
	.source, .references { max-width: 100%; text-align: start; padding: 3px 0; min-height: 24px; }
	.source > :global(svg), .task span { flex: none; }
	.source:hover, .references:hover { text-decoration: underline; }
	.references, .task, .receipt button { color: var(--blue); font-weight: 630; }
	small, footer { color: var(--muted); font-size: .78rem; }
	footer, .receipt { justify-content: space-between; padding-block: 8px; border-top: 1px solid var(--line); }
	.receipt { padding-inline: var(--edge); background: color-mix(in srgb,var(--blue) 8%,var(--surface)); }
	.receipt button { flex-shrink: 0; }
	.empty { text-align: center; display: grid; place-items: center; color: var(--muted); max-width: 28rem; margin: 10vh auto; }
	@container (max-width:760px) {
		.filters { flex-wrap: wrap; gap: 6px; }
		.filters select { flex: 1; }
		.filters .search { flex-basis: calc(100% - 60px); }
		.mast .hint { display: none; }
		article { grid-template-columns: auto minmax(0, 1fr); gap: 5px 12px; }
		.context { grid-column: 2; }
		.actions { grid-column: 1 / -1; justify-content: end; flex-wrap: wrap; }
		.actions button { flex: 1; }
		.source, .references { min-height: 32px; }
		.sheet { padding-block: 6px; }
	}
	@container (max-width:380px) {
		.mast { gap: 6px; }
		.context { grid-column: 1 / -1; }
		footer { flex-wrap: wrap; }
	}
	@media (max-height:490px) {
		.mast, .filters { padding-block: 4px; }
		.mast small { display:none; }
	}
</style>
