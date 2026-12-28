<script lang="ts">
	import { onNextPeriod } from '../tasks/periods'
	import { untrack, onDestroy } from 'svelte'
	import { createQuery } from '@tanstack/svelte-query'
	import type { Project, ProjectView, Lang } from '../board/types'
	import type { Navigation } from '../core/navigation.svelte'
	import { boardSource, taskQuery } from '../core/projects'
	import type { Session } from '../core/session'
	import { lastView } from '../views/memory'
	import Issue from '../shell/Issue.svelte'
	import ModuleIssue from '../shell/ModuleIssue.svelte'
	let {
		session,
		project,
		view,
		lang,
		nav,
		scope,
		masked = $bindable(false),
		waiting = false,
	}: {
		session: Session
		project: Project
		view: ProjectView
		lang: Lang
		nav: Navigation
		scope?: import('../filters/access').FilterScope
		masked?: boolean
		waiting?: boolean
	} = $props()
	const source = untrack(() => boardSource(session, project, view))
	const board = createQuery(() => source.getBoard)
	const detail = createQuery(() => taskQuery(session, waiting ? null : nav.current.task))
	function retry() {
		if (!waiting && !session.signal.aborted) void detail.refetch({ cancelRefetch: false })
	}
	function select(id: number | null, replace = false) {
		// A failed GET leaves the same URL active. Clicking that card again
		// is an explicit retry, even though no history entry should change.
		if (id && id === nav.current.task && detail.isError && !detail.data) retry()
		else nav.select(id, replace)
	}
	let zh = $derived(lang === 'zh-CN')
	// A failed or interrupted catalog must not leave the provisional
	// response available for a later retry after permissions change.
	let provisional = untrack(() => waiting)
	let closed = false
	let slow = $state(false)
	let restarting = $state(false)
	$effect(() => {
		slow = false
		if (waiting || restarting || board.data || board.isError) return
		const timer = setTimeout(() => (slow = true), 5000)
		return () => clearTimeout(timer)
	})
	async function restartBoard() {
		if (closed || waiting || restarting || board.data || session.signal.aborted) return
		restarting = true
		try {
			// TanStack deduplicates refetch against a pending first read. Cancel
			// this view's GET explicitly, leaving edits and the task request alone.
			await session.cache.cancelQueries({ queryKey: source.getBoard.queryKey, exact: true })
			if (!closed && !waiting && !session.signal.aborted && !board.data)
				void board.refetch({ cancelRefetch: false })
		} finally {
			restarting = false
		}
	}
	onDestroy(() => {
		closed = true
		if (provisional) session.cache.removeQueries({ queryKey: source.getBoard.queryKey, exact: true })
	})
	$effect(() => {
		if (waiting) return
		provisional = false
		return onNextPeriod(
			(board.data ?? []).map((b) => b.tasks),
			() => void board.refetch(),
		)
	})
</script>

<!-- The route owns the query and its AbortSignal. Start loading the renderer
     in parallel. Leaving the view tears down both query observers. -->
{#await import('../board/Board.svelte')}
	<div role="status" class="stage">{zh ? '正在打开看板…' : 'Opening board…'}</div>
{:then page}
	{#if waiting}
		<div role="status" class="stage">{zh ? '正在读取项目与访问权限…' : 'Loading projects and access…'}</div>
	{:else if board.isError}
		<Issue error={board.error} {lang} retry={() => board.refetch()} />
	{:else if !board.data}
		<div role="status" class="stage">
			{#if !restarting && (slow || board.fetchStatus === 'idle')}
				<p>
					{zh
						? '还没收到看板数据。可以继续等待，或重新加载栏目和任务。'
						: 'Still waiting for the board. You can wait or reload columns and tasks.'}
				</p>
				<button class="action solid" onclick={restartBoard}>{zh ? '重新加载看板' : 'Reload board'}</button>
			{:else}
				<p>{zh ? '正在加载栏目和任务…' : 'Loading columns and tasks…'}</p>
			{/if}
		</div>
	{:else}
		{#if detail.isError && !detail.data && nav.current.task}
			<div class="problem" role="alert">
				<span>{zh ? '无法打开此任务，请确认权限和网络。' : 'Check your access and connection.'}</span>
				<button class="action" onclick={retry}>{zh ? '重试' : 'Retry'}</button>
				<button class="action" onclick={() => nav.select(null)}>{zh ? '返回看板' : 'Back to board'}</button>
			</div>
		{/if}
		<page.default
			{lang}
			{project}
			{view}
			userId={session.user.id!}
			timezone={session.user.settings?.timezone}
			buckets={board.data}
			retryDetail={detail.isError ? retry : undefined}
			selection={detail.isError && !detail.data ? null : nav.current.task}
			anchorBucket={Number(nav.url.searchParams.get('bucket')) || undefined}
			detail={detail.data}
			onselect={select}
			guard={nav.guard}
			clean={nav.clean}
			onproject={session.guest ? undefined : (id: number) => nav.go('/projects/' + id)}
			onlinked={(id: number) => (session.guest ? nav.select(id, true) : nav.go('/tasks/' + id))}
			onmanageviews={session.guest || project.id! < 0
				? undefined
				: () => nav.go('/projects/' + project.id + '/settings/views?view=' + view.id)}
			onview={(v) => nav.go(lastView(session, project.id!, v.id!))}
			privateMode={masked}
			onprivacy={(value) => (masked = value)}
			apiBaseUrl={location.origin + '/api/v2'}
			{...source.actions}
			{scope}
		/>
	{/if}
{:catch}
	<ModuleIssue {zh} {nav} />
{/await}

<style>
	.problem {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 8px;
		font-size: 0.875rem;
		padding: 4px 12px;
		color: var(--error);
	}
</style>
