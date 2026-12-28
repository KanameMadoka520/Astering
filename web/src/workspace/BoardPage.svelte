<script lang="ts">
	import { openView } from '../core/viewLoader'
	import { onNextPeriod } from '../tasks/periods'
	import { untrack, onDestroy } from 'svelte'
	import { createQuery } from '@tanstack/svelte-query'
	import type { Project, ProjectView, Lang } from '../board/types'
	import type { Navigation } from '../core/navigation.svelte'
	import { boardSource, taskQuery } from '../core/projects'
	import { taskDeletionKey, type TaskDeletion } from '../conversations/taskDeletion'
	import type { Session } from '../core/session'
	import { Failure } from '../core/session'
	import RuleForm from '../views/RuleForm.svelte'
	import { lastView, rememberPath } from '../views/memory'
	import { readRule, writeRule, type Rule } from '../views/rule'
	import Issue from '../shell/Issue.svelte'
	import PendingRead from '../shell/PendingRead.svelte'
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
	// Opening a task only changes the drawer. Keep the same query and loaded pages.
	const listing = $derived.by(() => {
		const params = new URLSearchParams(nav.url.searchParams)
		params.delete('task')
		return params.toString()
	})
	const rule = $derived(readRule(new URLSearchParams(listing)))
	const active = $derived(!!(rule.q || rule.expression))
	const source = $derived(
		boardSource(
			session,
			project,
			view,
			active
				? {
						q: rule.q || undefined,
						filter: rule.expression || undefined,
						filter_include_nulls: rule.includeNulls || undefined,
						filter_timezone: session.user.settings?.timezone || undefined,
					}
				: undefined,
		),
	)
	function apply(next?: Rule) {
		const url = new URL(nav.url)
		writeRule(url.searchParams, next)
		nav.go(url.pathname + url.search + url.hash, true)
	}
	$effect(() => {
		if (waiting || !board.data || board.isError) return
		const query = new URLSearchParams()
		writeRule(query, rule)
		rememberPath(
			session,
			project.id!,
			view.id!,
			'/projects/' + project.id + '/' + view.id + (active ? '?' + query : ''),
		)
	})
	// The first read may fail before the lazy renderer has mounted. Until
	// then only `data` is tracked by the period timer. Explicitly subscribe
	// to errors as well so an early failure cannot leave a permanent loader.
	const board = createQuery(() => ({
		...source.getBoard,
		notifyOnChangeProps: ['data', 'isError', 'error'],
	}))
	const detail = createQuery(() => ({
		...taskQuery(session, waiting ? null : nav.current.task),
		notifyOnChangeProps: ['data', 'isError', 'error'],
	}))
	const deletion = createQuery<TaskDeletion>(() => ({
		queryKey: taskDeletionKey(project.id, nav.current.task),
		enabled: false,
	}))
	const deleted = $derived(
		deletion.data?.project === project.id && deletion.data?.task === nav.current.task &&
		detail.error instanceof Failure && detail.error.status === 404,
	)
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
	onDestroy(() => {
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
{#await openView('board/Board', () => import('../board/Board.svelte'))}
	<div role="status" class="stage">{zh ? '正在打开看板…' : 'Opening board…'}</div>
{:then page}
	{#if waiting}
		<PendingRead {session} {zh} kind="catalog" />
	{:else if board.isError}
		{#if active}
			<div class="problem">
				<button class="action" onclick={() => apply()}>{zh ? '清除筛选' : 'Clear filters'}</button>
			</div>
		{/if}
		{#if !masked && rule.expression && board.error instanceof Failure && [400, 422].includes(board.error.status)}
			<div class="stage">
				<p role="alert">
					{zh ? '请检查筛选字段、运算符和日期。' : 'Check filter fields, operators and dates.'}
				</p>
				<RuleForm {zh} {rule} {apply} search />
			</div>
		{:else}
			<Issue error={board.error} {lang} retry={() => board.refetch()} />
		{/if}
	{:else if !board.data}
		<PendingRead
			{session}
			{zh}
			kind="board"
			queryKey={source.getBoard.queryKey}
			retry={() => board.refetch({ cancelRefetch: false })}
		/>
	{:else}
		{#if detail.isError && !detail.data && nav.current.task}
			<div class="problem" role="alert">
				{#if deleted}
					<span>{zh ? '此任务已删除。' : 'This task was deleted.'}</span>
				{:else}
					<span>{zh ? '无法打开此任务，请确认权限和网络。' : 'Check your access and connection.'}</span>
					<button class="action" onclick={retry}>{zh ? '重试' : 'Retry'}</button>
				{/if}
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
			serverFilter={{ rule, active, apply }}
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
