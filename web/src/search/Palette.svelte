<script lang="ts">
	import { localize } from '../i18n/messages.svelte'
	import { onMount, tick, untrack } from 'svelte'
	import {
		Search,
		SquarePlus,
		ArrowUpRight,
		CircleCheck,
		FolderKanban,
		ListChecks,
		UsersRound,
		Tag,
		CornerDownLeft,
		CircleHelp,
		X,
		ChevronLeft,
		ChevronRight,
	} from '@lucide/svelte'
	import type { Session } from '../core/session'
	import type { Navigation } from '../core/navigation.svelte'
	import type { Lang, Project, Task } from '../board/types'
	import { frontend, projectChoice, recentProjects } from '../settings/preferred'
	import { quickTitles } from '../board/cards'
	import { zoneFor } from '../history/dates'
	import { parseDraft, literal, type Plan } from '../quick/parse'
	import Preview from '../quick/Preview.svelte'
	import ConfirmClose from '../quick/ConfirmClose.svelte'
	import {
		lookup,
		matchingProjects,
		prefixes,
		remote,
		directorySearch,
		shortcuts,
		type Filter,
		type Hit,
		type Results,
		type Scope,
	} from './lookup'
	let {
		session,
		lang,
		nav,
		projects,
		close,
		help,
		oncreated,
		start = false,
		standalone = false,
		permitted,
		projectProblem,
	}: {
		session: Session
		lang: Lang
		nav: Navigation
		projects: Project[]
		close: () => void
		help: () => void
		oncreated?: (tasks: Task[]) => void
		start?: boolean
		standalone?: boolean
		permitted?: () => boolean
		projectProblem?: { reload: () => void }
	} = $props()
	const uid = $props.id()
	let zh = $derived(lang === 'zh-CN')
	let dialog: HTMLDialogElement
	let query = $state(''),
		input = $state<HTMLInputElement>(),
		body = $state<HTMLTextAreaElement>()
	let creating = $state(untrack(() => start)),
		draft = $state(''),
		confirmingClose = $state(false),
		composing = false
	let scope = $state<Scope>('all'),
		label = $state<Filter>(),
		current = $state<number>()
	let page = $state(1),
		selected = $state(0),
		dirty = $state(false),
		loading = $state(false),
		error = $state(false),
		refresh = $state(0)
	let directory = $state.raw<Hit[]>([])
	let directoryLoading = $state(false)
	let result = $state.raw<Results>({ rows: [], more: false })
	let draftProject = $state(
		untrack(() => projectChoice(projects, session.user.settings, nav.current.project ?? undefined)),
	)
	let editor = $state.raw<{ plan: Plan; source: Project; draft: string }>()
	let candidates = $derived(
		projects.filter((p) => p.id && p.id > 0 && !p.is_archived && (p.max_permission ?? 0) >= 1),
	)
	let source = $derived(candidates.find((p) => p.id === draftProject))
	let mode = $derived(frontend(session.user.settings).quick_add_magic_mode)
	let prefix = $derived(prefixes(mode))
	let parsed = $derived(lookup(query, scope, mode))
	let all = $derived(parsed.scope === 'all')
	let suggestions = $derived(
		shortcuts(lang).filter(
			(item) =>
				all && page === 1 && (!query.trim() || item.title.toLowerCase().includes(query.trim().toLowerCase())),
		),
	)
	let local = $derived.by(() => {
		if (parsed.scope !== 'projects' && (!all || page > 1)) return { rows: [], more: false }
		if (all && !query.trim())
			return matchingProjects(recentProjects(session.user, projects), '', session.user.settings, 1, 6)
		return matchingProjects(projects, parsed.text, session.user.settings, page, all ? 5 : 20)
	})
	let rows = $derived([...suggestions, ...local.rows, ...result.rows, ...(loading ? [] : directory)])
	let active = $derived(rows[selected])
	let tabs = $derived([
		['all', localize('projectList.statusAll', zh ? '全部' : 'All')],
		['tasks', localize('quickActions.tasks', zh ? '任务' : 'Tasks')],
		['projects', localize('quickActions.projects', zh ? '项目' : 'Projects')],
		['labels', localize('quickActions.labels', zh ? '标签' : 'Labels')],
		['teams', localize('quickActions.teams', zh ? '团队' : 'Teams')],
	] as const)
	let type = $derived({
		task: localize('quickActions.resultTypes.task', zh ? '任务' : 'Task'),
		project: localize('quickActions.resultTypes.project', zh ? '项目' : 'Project'),
		label: localize('quickActions.resultTypes.label', zh ? '标签' : 'Label'),
		team: localize('quickActions.resultTypes.team', zh ? '团队' : 'Team'),
		jump: zh ? '前往' : 'Open',
		new: localize('misc.create', zh ? '新建' : 'Create'),
		help: zh ? '帮助' : 'Help',
	})
	let title = $derived(
		creating
			? localize('quickActions.cmds.newTask', zh ? '新建任务' : 'New task')
			: localize('quickActions.title', zh ? '搜索与快速操作' : 'Search and actions'),
	)
	const icons = {
		new: SquarePlus,
		help: CircleHelp,
		jump: ArrowUpRight,
		task: ListChecks,
		project: FolderKanban,
		team: UsersRound,
		label: Tag,
	}
	function reset() {
		selected = 0
		const list = document.getElementById(uid)
		if (list) list.scrollTop = 0
		page = 1
		error = false
		directory = []
		result = { rows: [], more: false }
	}
	function focus() {
		void tick().then(() => {
			;(creating ? body : input)?.focus({ preventScroll: true })
		})
	}
	function dismiss() {
		if (editor) return
		if (dirty && draft.trim()) {
			if (standalone) {
				confirmingClose = true
				return
			}
			if (!window.confirm(zh ? '放弃尚未创建的任务？' : 'Discard this task draft?')) return
		}
		dirty = false
		close()
	}
	function switchTo(next: Scope) {
		label = undefined
		current = undefined
		if (!parsed.limits) query = parsed.text
		scope = next
		reset()
		focus()
	}
	function go(path: string) {
		if (dirty && draft.trim() && !window.confirm(zh ? '放弃尚未创建的任务？' : 'Discard this task draft?'))
			return
		dirty = false
		close()
		void tick().then(() => {
			if (!session.signal.aborted) nav.go(path)
		})
	}
	function startNew() {
		if (!draft) draft = query.trim()
		creating = true
		focus()
	}
	function preview() {
		if (!source || editor || composing || permitted?.() === false) return
		const lines = quickTitles(draft)
		if (!lines.length || lines.length > 100) return
		const settings = session.user.settings
		const plan = parseDraft(draft, settings) ?? {
			rows: lines.map(literal),
			zone: zoneFor(settings?.timezone),
		}
		editor = { plan, source, draft }
	}
	function finish(created: Task[]) {
		const keepDraft = draft !== editor?.draft
		editor = undefined
		if (keepDraft) {
			focus()
			return
		}
		draft = ''
		dirty = false
		creating = false
		if (oncreated) {
			if (!standalone) close()
			if (standalone || created.length) oncreated(created)
			return
		}
		if (created.length === 1 && created[0].id) go('/tasks/' + created[0].id)
		else if (created[0]?.project_id) go('/projects/' + created[0].project_id)
		else close()
	}
	function accept(row: Hit | undefined) {
		if (!row) return
		if (row.kind === 'label' && row.label) {
			label = { id: row.label, title: row.title }
			scope = 'tasks'
			query = ''
			reset()
			focus()
			return
		}
		if (row.kind === 'new') startNew()
		else if (row.kind === 'help') {
			if (!dirty || !draft.trim() || window.confirm(zh ? '放弃尚未创建的任务？' : 'Discard this task draft?'))
				help()
		} else if (row.href) go(row.href)
	}
	function navigate(event: KeyboardEvent) {
		if (composing || event.isComposing || event.keyCode === 229) return
		if (event.key === 'Escape') {
			event.preventDefault()
			if (!event.repeat) dismiss()
			return
		}
		if (event.key === 'Enter') {
			event.preventDefault()
			if (!event.repeat && (!loading || active?.href || active?.kind === 'new')) accept(active)
			return
		}
		if (!rows.length || !['ArrowUp', 'ArrowDown'].includes(event.key)) return
		event.preventDefault()
		selected = (selected + (event.key === 'ArrowDown' ? 1 : -1) + rows.length) % rows.length
		void tick().then(() =>
			document.getElementById(uid + '-' + selected)?.scrollIntoView({ block: 'nearest' }),
		)
	}
	function advance(next: number) {
		if (next < 1 || loading) return
		page = next
		selected = 0
		directory = []
		result = { rows: [], more: false }
		focus()
	}
	$effect(() => {
		const position = page,
			filter = parsed,
			tag = label?.id,
			id = current
		const authorized = projects
		refresh
		error = false
		directory = []
		directoryLoading = false
		result = { rows: [], more: false }
		selected = 0
		if (creating || filter.scope === 'projects' || (filter.scope === 'all' && !filter.text)) {
			loading = false
			return
		}
		loading = true
		const controller = new AbortController()
		const signal = AbortSignal.any([controller.signal, session.signal])
		const timer = window.setTimeout(async () => {
			try {
				const data = await remote(session, authorized, filter, position, signal, tag, id)
				if (!signal.aborted) result = data
			} catch {
				if (!signal.aborted) error = true
			} finally {
				if (!signal.aborted) loading = false
			}
		}, 160)
		// Directory results never hold up a project or task. Skip them on fast edits, IDs and explicit scopes.
		let extra: number | undefined
		if (directorySearch(filter, position)) {
			directoryLoading = true
			extra = window.setTimeout(async () => {
				const items = await Promise.allSettled(
					(['labels', 'teams'] as const).map((scope) =>
						remote(session, authorized, { scope, text: filter.text }, 1, signal, undefined, undefined, 3),
					),
				)
				if (signal.aborted) return
				directory = items.flatMap((item) => (item.status === 'fulfilled' ? item.value.rows : []))
				if (items.some((item) => item.status === 'rejected')) error = true
				directoryLoading = false
			}, 390)
		}
		return () => {
			clearTimeout(extra)
			clearTimeout(timer)
			controller.abort()
		}
	})
	$effect(() => {
		if (!dirty || !draft.trim()) return
		return nav.guard(
			(leaving) =>
				!leaving && window.confirm(zh ? '离开将放弃尚未创建的任务。' : 'Leave and discard this draft?'),
		)
	})
	onMount(() => {
		dialog.showModal()
		focus()
		return () => dialog.close()
	})
</script>

<dialog
	bind:this={dialog}
	aria-label={title}
	oncancel={(e) => {
		e.preventDefault()
		dismiss()
	}}
>
	<header>
		<Search size={18} />
		<h2>{title}</h2>
		<button class="icon-key" onclick={dismiss} aria-label={localize('misc.close', zh ? '关闭' : 'Close')}>
			<X size={18} />
		</button>
	</header>
	{#if creating}
		<div class="composer">
			{#if projectProblem}
				<p role="alert">{zh ? '暂时无法核对项目权限。' : 'Could not verify project permissions.'}</p>
				<button class="action" onclick={projectProblem.reload}>
					{localize('sharing.retry', zh ? '重试' : 'Retry')}
				</button>
			{/if}
			<label>
				{zh ? '目标项目' : 'Destination project'}
				<select bind:value={draftProject}>
					<option value={0} disabled>{zh ? '请选择可编辑项目' : 'Choose a writable project'}</option>
					{#each candidates as p (p.id)}<option value={p.id}>{p.title} · #{p.id}</option>{/each}
				</select>
			</label>
			<label>
				{zh ? '任务标题，每行一项' : 'Task titles, one per line'}
				<textarea
					bind:this={body}
					rows="4"
					bind:value={draft}
					oninput={() => (dirty = true)}
					oncompositionstart={() => (composing = true)}
					oncompositionend={() => (composing = false)}
					onkeydown={(e) => {
						if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && !e.isComposing && e.keyCode !== 229) {
							e.preventDefault()
							preview()
						}
					}}
					placeholder={zh ? '明天 14:30 核对观测记录' : 'Review field notes tomorrow 14:30'}></textarea>
			</label>
			{#if quickTitles(draft).length > 100}<p role="alert">
					{zh ? '每批最多 100 项。' : 'At most 100 per batch.'}
				</p>{/if}
			{#if !candidates.length && !projectProblem}
				{#if standalone}
					<p role="status">{zh ? '没有可新建任务的项目。' : 'No writable projects available.'}</p>
				{:else}
					<button class="action" onclick={() => go('/projects/new')}>
						{zh ? '先创建一个项目' : 'Create a project first'}
					</button>
				{/if}
			{/if}
			<div class="actions">
				{#if !standalone}
					<button
						class="action"
						onclick={() => {
							creating = false
							focus()
						}}
					>
						{zh ? '返回搜索' : 'Back to search'}
					</button>
				{/if}
				<button
					class="action primary"
					disabled={!source || !draft.trim() || quickTitles(draft).length > 100 || permitted?.() === false}
					onclick={preview}
				>
					{zh ? '预览任务' : 'Preview tasks'}<ArrowUpRight size={15} />
				</button>
			</div>
		</div>
	{:else}
		<div class="search">
			<input
				bind:this={input}
				value={query}
				maxlength="512"
				type="search"
				role="combobox"
				autocomplete="off"
				spellcheck="false"
				aria-controls={uid}
				aria-expanded={rows.length > 0}
				aria-autocomplete="list"
				aria-activedescendant={active ? uid + '-' + selected : undefined}
				oncompositionstart={() => (composing = true)}
				oncompositionend={() => (composing = false)}
				onblur={() => (composing = false)}
				aria-label={title}
				placeholder={localize(
					'quickActions.placeholder',
					zh ? '输入任务、项目、标签或团队…' : 'Find tasks, projects, labels or teams…',
				)}
				oninput={(e) => {
					query = e.currentTarget.value
					reset()
				}}
				onkeydown={navigate}
			/>
			<div class="tabs">
				{#each tabs as tab}
					<button class="action" aria-pressed={parsed.scope === tab[0]} onclick={() => switchTo(tab[0])}>
						{tab[1]}
					</button>
				{/each}
			</div>
			{#if parsed.limits}
				<div class="narrow">
					{#if parsed.limits.project}<span>{prefix.project}{parsed.limits.project}</span>{/if}
					{#each parsed.limits.labels as tag}<span>{prefix.label}{tag}</span>{/each}
					<button class="action" onclick={() => switchTo('tasks')}>
						{zh ? '按原文查找' : 'Literal search'}
					</button>
				</div>
			{:else if parsed.scope === 'tasks'}
				<div class="narrow">
					{#if label}<button
							class="action"
							onclick={() => {
								label = undefined
								reset()
								focus()
							}}
						>
							<Tag size={14} />{label.title}<X size={15} />
						</button>{/if}
					<select
						value={current ?? 0}
						aria-label={zh ? '限定项目' : 'Limit to project'}
						onchange={(e) => {
							current = Number(e.currentTarget.value) || undefined
							reset()
							focus()
						}}
					>
						<option value={0}>{zh ? '全部项目' : 'All projects'}</option>
						{#each projects as p (p.id)}<option value={p.id}>{p.title} · #{p.id}</option>{/each}
					</select>
				</div>
			{/if}
		</div>
		<div class="notice" role="status">
			{#if loading || (directoryLoading && !rows.length)}{zh ? '正在查找…' : 'Searching…'}{:else if error}{zh
					? '部分结果暂时无法读取。'
					: 'Some results unavailable.'}
				<button class="action" onclick={() => refresh++}>
					{localize('sharing.retry', zh ? '重试' : 'Retry')}
				</button>
			{:else if result.missing === 'project'}{zh
					? '未找到唯一项目，请使用完整名称或项目代号。'
					: 'Use an exact, unique project name or identifier.'}
			{:else if result.missing === 'label'}{zh
					? '请使用最多 8 个明确的标签名。如有重名，请在标签页选择。'
					: 'Use up to eight unambiguous label names or select one in Labels.'}
			{:else if !rows.length}{localize('filters.noResults', zh ? '未找到匹配项。' : 'No matches.')}
			{:else if !query && all}{zh ? '快捷操作与最近的项目' : 'Actions and recent projects'}
			{:else}{zh ? '本页 ' + rows.length + ' 项' : 'Showing ' + rows.length}{/if}
		</div>
		<div class="results" role="listbox" aria-label={zh ? '搜索结果' : 'Search results'} id={uid}>
			{#each rows as row, i (row.key)}
				{const Icon = $derived(row.done && row.kind === 'task' ? CircleCheck : icons[row.kind])}
				<button
					role="option"
					tabindex="-1"
					aria-selected={selected === i}
					id={uid + '-' + i}
					onclick={() => accept(row)}
				>
					<Icon size={17} /><span>
						<bdi>{row.title}</bdi>{#if row.sub}<small>{row.sub}</small>{/if}
					</span>
					<small>
						{row.done
							? row.kind === 'task'
								? zh
									? '已完成'
									: 'Done'
								: zh
									? '归档'
									: 'Archived'
							: type[row.kind]}
					</small>
					{#if selected === i}<CornerDownLeft size={15} />{/if}
				</button>
			{/each}
		</div>
		<footer>
			{#if all && local.more}
				<button class="action" onclick={() => switchTo('projects')}>
					{zh ? '更多项目' : 'More projects'}
				</button>
			{:else if page === 1 && !result.more && !local.more}
				<small>
					{prefix.project}{zh ? '项目' : 'project'} · {prefix.label}{zh ? '标签' : 'label'} · {prefix.team}{zh
						? '团队'
						: 'team'}
				</small>
			{/if}
			{#if page > 1 || result.more || (!all && local.more)}
				<button
					class="icon-key"
					disabled={loading || page < 2}
					aria-label={localize('misc.previous', zh ? '上一页' : 'Previous page')}
					onclick={() => advance(page - 1)}
				>
					<ChevronLeft size={17} />
				</button>
				<span>{page}</span>
				<button
					class="icon-key"
					disabled={loading || !(result.more || (!all && local.more))}
					aria-label={localize('misc.next', zh ? '下一页' : 'Next page')}
					onclick={() => advance(page + 1)}
				>
					<ChevronRight size={17} />
				</button>
			{/if}
			<button class="action primary" onclick={startNew}>
				<SquarePlus size={16} />{localize('quickActions.cmds.newTask', zh ? '新建任务' : 'New task')}
			</button>
		</footer>
	{/if}
</dialog>
{#if confirmingClose}<ConfirmClose
		{lang}
		close={() => {
			confirmingClose = false
			focus()
		}}
		discard={() => {
			confirmingClose = false
			dirty = false
			draft = ''
			close()
		}}
	/>{/if}
{#if editor}<Preview
		{session}
		{lang}
		source={editor.source}
		parsed={editor.plan}
		draft={editor.draft}
		guard={nav.guard}
		allowed={permitted}
		options={{}}
		{finish}
		abandonUnconfirmed={standalone ? () => finish([]) : undefined}
		close={() => {
			editor = undefined
			focus()
		}}
	/>{/if}

<style>
	dialog {
		position: fixed;
		inset: auto;
		top: clamp(24px, 11vh, 148px);
		left: 50%;
		transform: translateX(-50%);
		margin: 0;
		padding: 0;
		width: min(42rem, 96vw);
		max-width: 96vw;
		max-height: min(76dvh, 44rem);
		color: var(--ink);
		background: var(--surface);
		border: 1px solid var(--ink);
		border-top-width: 5px;
		box-shadow: 0 12px 60px #03162240;
		overscroll-behavior: contain;
	}
	dialog[open] {
		display: flex;
		flex-direction: column;
	}
	dialog::backdrop {
		background: #0e151d78;
	}
	header,
	footer,
	.actions,
	.tabs,
	.narrow {
		display: flex;
		align-items: center;
		gap: 6px;
		flex-wrap: wrap;
	}
	header,
	.search,
	footer,
	.notice {
		padding-inline: clamp(10px, 2.4vw, 20px);
	}
	header {
		flex: none;
	}
	h2 {
		font-size: 0.98rem;
		margin: 0 auto 0 0;
	}
	input,
	select,
	textarea {
		width: 100%;
		padding: 11px 12px;
		min-height: 44px;
		background: var(--dim);
		color: var(--ink);
		border: 1px solid var(--line);
		font-size: max(16px, 1rem);
	}
	input {
		border: 0;
		border-bottom: 2px solid currentColor;
	}
	.tabs {
		gap: 4px;
		padding-block: 6px;
	}
	.tabs button {
		min-height: 35px;
		padding: 4px 10px;
		font-size: 0.84rem;
		border-width: 0;
	}
	[aria-pressed='true'] {
		background: var(--ink);
		color: var(--surface);
	}
	.narrow button {
		max-width: 50%;
		white-space: normal;
		overflow-wrap: anywhere;
	}
	.narrow select {
		flex: 1;
		min-width: 120px;
	}
	.notice {
		color: var(--muted);
		font-size: 0.81rem;
		padding-block: 4px 6px;
	}
	.results {
		overflow: auto;
		min-height: 45px;
		padding: 2px 6px;
		overscroll-behavior: contain;
	}
	.results button {
		width: 100%;
		min-height: 46px;
		color: var(--ink);
		background: none;
		border: none;
		text-align: start;
		padding: 9px 14px;
		cursor: pointer;
		display: grid;
		grid-template-columns: 18px minmax(0, 1fr) auto 16px;
		align-items: center;
		gap: 9px;
		border-left: 3px solid transparent;
		line-height: 1.35;
	}
	.results button:hover {
		background: var(--dim);
	}
	.results button[aria-selected='true'] {
		background: color-mix(in srgb, var(--blue) 9%, var(--surface));
		border-left-color: var(--blue);
	}
	.results span {
		overflow-wrap: anywhere;
	}
	.results span small {
		display: block;
		color: var(--muted);
		margin-top: 3px;
	}
	.results small,
	footer small {
		color: var(--muted);
		font-size: 0.78rem;
	}
	footer {
		padding-block: 7px;
		flex: none;
		border-top: 1px solid var(--line);
	}
	footer .action.primary {
		margin-inline-start: auto;
	}
	.composer {
		display: grid;
		gap: 14px;
		padding: 12px 18px 20px;
		overflow: auto;
		min-height: 0;
	}
	label {
		display: grid;
		gap: 5px;
	}
	textarea {
		resize: vertical;
		min-height: 100px;
	}
	.actions {
		justify-content: space-between;
	}
	@media (max-width: 600px) {
		dialog {
			top: max(env(safe-area-inset-top), 8px);
			max-height: calc(100dvh - 16px - env(safe-area-inset-top) - env(safe-area-inset-bottom));
		}
		.tabs button {
			flex: 1;
			min-height: 42px;
			padding-inline: 5px;
		}
		.results button {
			padding-inline: 7px;
			gap: 6px;
		}
	}
	@media (max-height: 500px) {
		dialog {
			top: 0;
			max-height: 100dvh;
		}
		.tabs {
			flex-wrap: nowrap;
			overflow-x: auto;
			padding-block: 2px;
		}
		.tabs button {
			min-height: 34px;
		}
		header,
		.notice,
		.search,
		footer {
			padding-inline: 8px;
		}
		header {
			position: sticky;
			top: 0;
		}
		.results {
			flex-shrink: 0;
			min-height: 0;
			max-height: 44vh;
		}
		dialog {
			overflow: auto;
		}
	}
	.narrow span {
		overflow-wrap: anywhere;
		max-width: 100%;
		font-size: 0.875rem;
	}
</style>
