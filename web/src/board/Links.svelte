<script lang="ts">
	import { localize } from '../i18n/messages.svelte'
	import { shortcut } from '../board/shortcut'
	import { ArrowUpRight, Check, Link2, Unlink, Plus, Search, X } from '@lucide/svelte'
	import { onDestroy, tick } from 'svelte'
	import type { BoardModel } from './model.svelte'
	import { hasId, type Card } from './hierarchy'
	import type { Relation } from './types'
	import { Failure } from '../core/session'
	import { projectIndex } from '../core/projects'
	import { zoneFor } from '../history/dates'
	import Preview from '../quick/Preview.svelte'
	import { literal, parse, type Plan } from '../quick/parse'
	let {
		board,
		task,
		select,
		prepareNavigation,
	}: { board: BoardModel; task: Card; select: (card: Card) => void; prepareNavigation?: () => boolean | Promise<boolean> } = $props()
	let zh = $derived(board.props.lang === 'zh-CN')
	const labels = {
		subtask: ['子任务', 'Subtasks'],
		parenttask: ['上级任务', 'Parent tasks'],
		related: ['相关任务', 'Related'],
		blocking: ['阻塞的任务', 'Blocks'],
		blocked: ['受其阻塞', 'Blocked by'],
		precedes: ['后续任务', 'Precedes'],
		follows: ['前置任务', 'Follows'],
		duplicateof: ['重复于', 'Duplicate of'],
		duplicates: ['重复项', 'Duplicates'],
		copiedfrom: ['复制来源', 'Copied from'],
		copiedto: ['已复制到', 'Copied to'],
	} satisfies Record<Relation, [string, string]>
	const types = Object.keys(labels) as Relation[]
	let edit = $derived(board.editableDetail(task) && !!board.props.relate)
	let kind = $derived<Relation>(board.account.relation)
	let open = $state(false),
		text = $state(''),
		busy = $state(false),
		opening = $state(false),
		loading = $state(false),
		failed = $state(false),
		error = $state('')
	let prompt = $state.raw<{ item: Card; kind: Relation; remove: boolean }>()
	let input = $state<HTMLInputElement>()
	let projectNames = $state.raw(new Map<number, string>())
	let review = $state.raw<{ parsed: Plan; kind: Relation; draft: string }>()
	let session = $derived(board.props.session)
	let canCreate = $derived(
		edit &&
			session &&
			!session.guest &&
			board.props.project.id === task.project_id &&
			(task.project_id ?? 0) > 0,
	)
	let results = $state.raw<Card[]>([])
	let groups = $derived(
		types
			.map((kind) => ({ kind, items: task.related_tasks?.[kind]?.filter(hasId) ?? [] }))
			.filter((g) => g.items.length),
	)
	let visible = $state<Record<string, number>>({})
	let total = $derived(groups.reduce((sum, g) => sum + g.items.length, 0))
	let linked = $derived(new Set(task.related_tasks?.[kind]?.map((t) => t.id) ?? []))
	let query = $derived(text.trim())
	let alive = true
	onDestroy(() => (alive = false))
	$effect(() => {
		const search = board.props.findrelated
		const term = query
		const owner = task.project_id
		results = []
		failed = false
		loading = false
		if (!edit || !open || !search || !term || prompt) return
		const abort = new AbortController()
		loading = true
		const id = setTimeout(async () => {
			try {
				const items = await search(term, abort.signal)
				if (abort.signal.aborted) return
				results = items
					.filter(hasId)
					.filter((t) => t.id !== task.id)
					.sort((a, b) => Number(b.project_id === owner) - Number(a.project_id === owner))
			} catch {
				if (!abort.signal.aborted) failed = true
			} finally {
				if (!abort.signal.aborted) loading = false
			}
		}, 220)
		return () => {
			clearTimeout(id)
			abort.abort()
		}
	})
	$effect(() => {
		const account = session
		const foreign =
			results.some((item) => item.project_id !== task.project_id) ||
			groups.some((group) => group.items.some((item) => item.project_id !== task.project_id))
		if (!account || !foreign) return
		let current = true
		void account.cache
			.fetchQuery(projectIndex(account))
			.then((names) => {
				if (current && !account.signal.aborted)
					projectNames = new Map(names.flatMap((p) => (p.id && p.title ? [[p.id, p.title] as const] : [])))
			})
			.catch(() => {})
		return () => {
			current = false
		}
	})
	function projectName(item: Card) {
		return item.project_id && item.project_id !== task.project_id
			? (projectNames.get(item.project_id) ??
					board.props.scope?.sources.get(item.project_id)?.title ??
					'#' + item.project_id)
			: ''
	}
	function create() {
		if (!canCreate || !session || review || !query) return
		const settings = session.user.settings
		const parsed = parse([query], settings) ?? { rows: [literal(query)], zone: zoneFor(settings?.timezone) }
		review = { parsed, kind, draft: text }
	}
	function closeReview() {
		review = undefined
		void tick().then(() => input?.focus({ preventScroll: true }))
	}
	async function view(item: Card) {
		if (opening || busy) return
		opening = true
		try {
			if (prepareNavigation && !(await prepareNavigation())) return
			if (!alive || session?.signal.aborted || board.mask) return
			if (board.index.loaded.has(item.id)) select(item)
			else if (item.project_id === task.project_id) board.props.onselect(item.id, true)
			else board.props.onlinked?.(item.id)
		} finally {
			opening = false
		}
	}
	async function change() {
		if (!prompt || busy || !edit || !board.props.relate) return
		busy = true
		error = ''
		try {
			await board.props.relate(task, prompt.item, prompt.kind, prompt.remove)
			text = ''
			prompt = undefined
			open = false
		} catch (err) {
			error =
				err instanceof Failure && err.code === 4023
					? zh
						? '这会形成循环，请选择其他任务。'
						: 'This would create a cycle. Choose another task.'
					: err instanceof Failure && err.code === 4008
						? zh
							? '关联已存在。'
							: 'This link already exists.'
						: err instanceof Failure && err.status === 403
							? zh
								? '任务访问权限已变更。'
								: 'Task access has changed.'
							: zh
								? '未能确认保存结果，请刷新核对。'
								: 'Could not confirm the change. Refresh to check.'
		} finally {
			busy = false
		}
	}
	function name(k: Relation) {
		return labels[k][zh ? 0 : 1]
	}
</script>

{#if !board.mask && (total || edit)}
	<section class="links">
		<header>
			<h4><Link2 size={16} /> {zh ? '任务关联' : 'Task links'} · {total}</h4>
			{#if edit && !prompt && board.props.findrelated}
				<button
					class="ba-control"
					{@attach shortcut('link')}
					aria-expanded={open}
					onclick={async () => {
						open = !open
						await tick()
						input?.focus()
					}}
				>
					{#if open}<X size={15} />{zh ? '收起' : 'Close'}{:else}<Plus size={15} />{zh
							? '添加关联'
							: 'Add link'}{/if}
				</button>
			{/if}
		</header>
		{#if edit && prompt}
			<div class="composer">
				<strong>
					{prompt.remove ? (zh ? '解除关联' : 'Unlink') : zh ? '建立关联' : 'Link as'} · {name(prompt.kind)}
				</strong>
				<p>{prompt.item.title}</p>
				{#if prompt.item.project_id !== task.project_id}<small>
						{zh
							? '此任务属于另一个项目。关联不会授予项目访问权限。'
							: 'This is a different project. Linking does not grant access.'}
					</small>{/if}
				{#if prompt.remove}<small>{zh ? '两项任务都会保留。' : 'Both tasks will be kept.'}</small>{/if}
				{#if error}<p role="alert" class="ba-issue">{error}</p>{/if}
				<footer>
					<button
						class="ba-control"
						disabled={busy}
						onclick={() => {
							prompt = undefined
							error = ''
						}}
					>
						{localize('misc.cancel', zh ? '取消' : 'Cancel')}
					</button>
					<button class="ba-control ba-solid" disabled={busy} onclick={change}>
						{busy ? (localize('misc.saving', zh ? '保存中…' : 'Saving…')) : localize('misc.confirm', zh ? '确认' : 'Confirm')}
					</button>
				</footer>
			</div>
		{:else if edit && open}
			<div class="composer">
				<label>
					{zh ? '对方是此任务的' : 'Relationship'}
					<select bind:value={kind}>
						{#each types as k}<option value={k}>{name(k)}</option>{/each}
					</select>
				</label>
				<label class="find">
					<Search size={16} /><input
						bind:this={input}
						type="search"
						bind:value={text}
						placeholder={zh ? '输入标题、项目编号-序号或 #ID' : 'Title, CODE-123 or #ID'}
						aria-label={zh ? '搜索要关联的任务' : 'Search tasks to link'}
						onkeydown={(event) => {
							if (event.key !== 'Enter' || event.isComposing || event.keyCode === 229) return
							if (!canCreate || !query) return
							event.preventDefault()
							if (
								!loading &&
								!failed &&
								results.length === 1 &&
								results[0].title === query &&
								!linked.has(results[0].id)
							)
								prompt = { item: results[0], kind, remove: false }
							else create()
						}}
					/>
				</label>
				{#if query}
					{#if loading}<p role="status">{zh ? '正在查找…' : 'Searching…'}</p>
					{:else if failed}<p role="alert">
							{zh ? '读取失败，请重试。' : 'Could not load tasks. Try again.'}
						</p>
					{:else if !results.length}<p role="status">
							{zh ? '没有找到可关联的任务。' : 'No available matches.'}
						</p>
					{:else}
						{#each results as item (item.id)}
							<button
								class="entry ba-control"
								disabled={linked.has(item.id)}
								onclick={() => (prompt = { item, kind, remove: false })}
							>
								<span class="code">{item.identifier || '#' + item.id}</span>
								<span>
									{item.title}{#if projectName(item)}<small>{projectName(item)}</small>{/if}
								</span>
								{#if linked.has(item.id)}<Check size={16} />{:else}<Plus size={16} />{/if}
							</button>
						{/each}
					{/if}
					{#if canCreate}
						<button class="entry ba-control" onclick={create}>
							<Plus size={16} />
							<span><bdi>{query}</bdi><small>{zh ? '新建并关联任务' : 'Create and link task'}</small></span>
						</button>
					{/if}
				{/if}
			</div>
		{/if}
		{#each groups as group (group.kind)}
			<div class="kind">
				<strong>{name(group.kind)} · {group.items.length}</strong>
				{#if group.kind === 'subtask'}
					{const n = $derived(group.items.filter((i) => i.done).length)}
					<progress value={n} max={group.items.length} aria-label={zh ? '已完成子任务' : 'Subtasks completed'}
					></progress><span>{n}/{group.items.length}</span>
				{/if}
			</div>
			{#each group.items.slice(0, visible[group.kind] ?? 8) as item (item.id)}
				<div class="row">
					<button class="entry ba-control" onclick={() => view(item)} aria-disabled={opening} disabled={busy}>
						{#if item.done}<Check size={15} />{:else}<span class="dot"></span>{/if}
						<span class={{ done: item.done }}>
							{item.title}{#if projectName(item)}<small>{projectName(item)}</small>{/if}
						</span><ArrowUpRight size={14} />
					</button>
					{#if edit}<button
							class="ba-control ba-icon"
							disabled={busy}
							aria-label={(zh ? '解除关联 ' : 'Unlink ') + item.title}
							onclick={() => {
								prompt = { kind: group.kind, item, remove: true }
								error = ''
							}}
						>
							<Unlink size={15} />
						</button>{/if}
				</div>
			{/each}
			{#if group.items.length > (visible[group.kind] ?? 8)}
				<button class="ba-control" onclick={() => (visible[group.kind] = (visible[group.kind] ?? 8) + 24)}>
					{zh ? '显示更多' : 'Show more'} · {group.items.length - (visible[group.kind] ?? 8)}
				</button>
			{/if}
		{/each}
	</section>
{/if}

{#if review && session}
	<Preview
		{session}
		lang={board.props.lang}
		guard={board.props.guard}
		allowed={() => !!canCreate}
		source={board.props.project}
		parsed={review.parsed}
		draft={review.draft}
		relation={{ task, kind: review.kind }}
		options={{}}
		close={closeReview}
		finish={(tasks) => {
			if (text === review?.draft) {
				text = ''
				if (tasks.length) open = false
			}
			closeReview()
		}}
	/>
{/if}

<style>
	.entry small {
		display: block;
		color: var(--muted);
	}
	.links {
		border-top: 2px solid var(--ink);
		margin-top: 20px;
		overflow-wrap: anywhere;
	}
	header,
	footer,
	.row,
	.kind,
	h4,
	label {
		display: flex;
		gap: 8px;
		align-items: center;
		justify-content: space-between;
	}
	footer {
		justify-content: flex-end;
		margin-top: 8px;
	}
	h4 {
		font-size: 0.92rem;
		margin: 14px 0;
	}
	.kind {
		font-size: 0.78rem;
		color: var(--muted);
		padding: 10px 0 6px;
	}
	.kind progress {
		flex: 1;
		min-width: 0;
		height: 6px;
		accent-color: var(--ink);
	}
	.composer {
		padding: 10px 12px;
		background: var(--dim);
		border-inline-start: 3px solid var(--ink);
		margin-bottom: 10px;
		font-size: 0.875rem;
	}
	.composer p {
		margin: 8px 0;
	}
	small {
		display: block;
		color: var(--muted);
	}
	.row {
		border-bottom: 1px solid var(--line);
		gap: 4px;
	}
	.links .entry {
		display: flex;
		flex: 1;
		align-items: center;
		justify-content: flex-start;
		text-align: start;
		padding: 8px 5px;
		width: 100%;
		font-weight: 550;
		min-height: 40px;
	}
	.entry :global(svg) {
		flex: none;
	}
	.entry span:nth-child(2) {
		flex: 1;
	}
	.code {
		font: 500 0.72rem var(--mono);
		max-width: 30%;
		color: var(--muted);
	}
	.dot {
		width: 7px;
		height: 7px;
		border-radius: 100%;
		margin-inline: 4px;
		background: var(--ink);
	}
	.done {
		color: var(--muted);
		text-decoration: line-through;
	}
	.find {
		border-bottom: 1px solid var(--ink);
		margin: 7px 0;
	}
	input,
	select {
		min-width: 0;
		padding: 7px;
		background: var(--surface);
		color: var(--ink);
		border: 1px solid var(--line);
		font-size: 1rem;
	}
	input {
		flex: 1;
		border: 0;
		background: transparent;
	}
	select {
		max-width: 56%;
	}
</style>
