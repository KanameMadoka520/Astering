<script lang="ts">
	import { localize } from '../i18n/messages.svelte'
	import { isolateDraft } from './offlineDraft'
	import { openView } from '../core/viewLoader'
	import { onNextPeriod } from '../tasks/periods'
	import { untrack, onDestroy } from 'svelte'
	import { createQuery, hashKey } from '@tanstack/svelte-query'
	import type { Project, ProjectView, Lang } from '../board/types'
	import { retryableBoardRead } from '../board/recovery'
	import type { Navigation } from '../core/navigation.svelte'
	import { boardSource, confirmedRead, recheckOpenTask, taskQuery } from '../core/projects'
	import { taskDeletionKey, type TaskDeletion } from '../conversations/taskDeletion'
	import type { Session } from '../core/session'
	import { Failure } from '../core/session'
	import { userShow } from '@sdk/sdk.gen'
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
		catalogError,
		masked = $bindable(false),
		waiting = false,
	}: {
		session: Session
		project: Project
		view: ProjectView
		lang: Lang
		nav: Navigation
		scope?: import('../filters/access').FilterScope
		catalogError?: unknown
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
	let online = $derived(session.site.online)
	let needsVerification = $state(untrack(() => !session.site.online))
	let verifying = $state(false)
	let checking = $state(false)
	let unreachable = $state(false)
	let probe: AbortController | undefined
	let connection = 0
	let destroyed = false
	let recoverable = $derived(retryableBoardRead(board.error))
	let catalogUnavailable = $derived(retryableBoardRead(catalogError))
	let paused = $derived(!!board.data && (!online || needsVerification || recoverable || catalogUnavailable))
	let recoveringDialog = $state(false)
	let recovery = $state<HTMLDialogElement>()
	$effect.pre(() => {
		if ((recoverable || catalogUnavailable) && board.data) needsVerification = true
		const drawer = paused && document.querySelector<HTMLDialogElement>('[data-board] dialog[open]')
		if (!drawer) {
			recoveringDialog = false
			return
		}
		if (!online && !recoverable && !catalogUnavailable && !session.guest) {
			const release = isolateDraft(drawer, () => (recoveringDialog = true))
			if (release) {
				recoveringDialog = false
				return release
			}
		}
		recoveringDialog = true
	})
	$effect(() => {
		if (!recoveringDialog || !recovery) return
		const dialog = recovery
		dialog.showModal()
		return () => dialog.close()
	})
	async function verify() {
		if (!online || verifying || destroyed || session.signal.aborted) return
		const attempt = connection
		verifying = true
		try {
			// A task may have moved out of this project or been edited during
			// the outage. Wait for its own access check before resuming writes.
			const task = nav.current.task
			const taskRead = task && recheckOpenTask(session, task)
			const queryKey = source.getBoard.queryKey
			const read = { throwOnError: true, cancelRefetch: false }
			const catalog = () => session.cache.invalidateQueries({ queryKey: ['projects'], exact: true }, read)
			const [result] = await Promise.all([
				confirmedRead(session, queryKey, () => board.refetch(read)),
				session.guest ? catalog() : confirmedRead(session, ['projects'], catalog),
				taskRead,
			])
			if (
				!result.isError &&
				online &&
				connection === attempt &&
				!session.signal.aborted &&
				!destroyed &&
				task === nav.current.task &&
				hashKey(queryKey) === hashKey(source.getBoard.queryKey)
			)
				needsVerification = false
		} catch {
			// A successful board read alone cannot establish editing permission.
		} finally {
			verifying = false
			if (online && attempt !== connection && needsVerification && !session.signal.aborted) void verify()
		}
	}
	function connectivity(reachable: boolean) {
		unreachable = false
		if (!reachable) {
			connection++
			needsVerification = true
		} else if (needsVerification) void verify()
	}
	$effect(() => session.site.listen(connectivity))
	// No polling and no write retry. A fresh response only initiates the
	// project, board and open-task checks in verify() before editing resumes.
	async function checkSite() {
		if (checking || online || verifying || destroyed) return
		checking = true
		unreachable = false
		probe = new AbortController()
		try {
			await userShow({
				client: session.client,
				signal: AbortSignal.any([probe.signal, AbortSignal.timeout(6000)]),
			})
		} catch {
			if (!destroyed && !session.signal.aborted && !online) unreachable = true
		} finally {
			checking = false
		}
	}
	const detail = createQuery(() => ({
		...taskQuery(session, waiting ? null : nav.current.task),
		notifyOnChangeProps: ['data', 'isError', 'error'],
	}))
	const deletion = createQuery<TaskDeletion>(() => ({
		queryKey: taskDeletionKey(project.id, nav.current.task),
		enabled: false,
	}))
	const deleted = $derived(
		deletion.data?.project === project.id &&
			deletion.data?.task === nav.current.task &&
			detail.error instanceof Failure &&
			detail.error.status === 404,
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
		destroyed = true
		probe?.abort()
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

{#snippet recoveryNotice()}
	<div class="problem recovery" role="status">
		<span>
			{!online
				? unreachable
					? zh
						? '暂时连不上本站，看板编辑已暂停。'
						: 'Cannot reach this site. Board editing is paused.'
					: zh
						? '设备提示离线。若仍能访问本站，可检查连接并重新核对权限。'
						: 'Your device reports it is offline. Check this site to verify access again.'
				: zh
					? '暂时无法核对看板权限。编辑已暂停，重新读取后可继续。'
					: 'Board access could not be verified. Editing is paused. Refresh to continue.'}
		</span>
		{#if !online}
			<button class="action frame" disabled={checking || verifying} onclick={checkSite}>
				{checking ? (zh ? '正在连接…' : 'Checking…') : zh ? '检查连接' : 'Check connection'}
			</button>
		{/if}
		<button class="action" disabled={!online || verifying} onclick={verify}>
			{verifying ? (zh ? '正在重新读取…' : 'Refreshing…') : zh ? '重新读取' : 'Refresh'}
		</button>
	</div>
{/snippet}

<!-- The route owns the query and its AbortSignal. Start loading the renderer
     in parallel. Leaving the view tears down both query observers. -->
{#await openView('board/Board', () => import('../board/Board.svelte'))}
	<div role="status" class="stage">{zh ? '正在打开看板…' : 'Opening board…'}</div>
{:then page}
	{#if waiting}
		<PendingRead {session} {zh} kind="catalog" />
	{:else if board.isError && (!board.data || !recoverable)}
		{#if active}
			<div class="problem">
				<button class="action" onclick={() => apply()}>
					{localize('filters.clear', zh ? '清除筛选' : 'Clear filters')}
				</button>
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
			<Issue error={board.error} {lang} retry={() => (needsVerification ? verify() : board.refetch())} />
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
		{#if paused}
			{#if recoveringDialog}
				<dialog
					bind:this={recovery}
					aria-label={zh ? '看板恢复' : 'Board recovery'}
					oncancel={(event) => event.preventDefault()}
				>
					{@render recoveryNotice()}
					{#if !session.guest}<button class="action" onclick={() => nav.go('/projects')}>
							{zh ? '返回项目目录' : 'Back to projects'}
						</button>{/if}
				</dialog>
			{:else}
				{@render recoveryNotice()}
			{/if}
		{/if}
		{#if detail.isError && !detail.data && nav.current.task}
			<div class="problem" role="alert">
				{#if deleted}
					<span>{zh ? '此任务已删除。' : 'This task was deleted.'}</span>
				{:else}
					<span>{zh ? '无法打开此任务，请确认权限和网络。' : 'Check your access and connection.'}</span>
					<button class="action" onclick={retry}>{localize('sharing.retry', zh ? '重试' : 'Retry')}</button>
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
			canReload={nav.canReload}
			onproject={session.guest ? undefined : (id: number) => nav.go('/projects/' + id)}
			onprojectfiles={session.guest ? undefined : (id: number) => nav.go('/drive?view=team&project=' + id)}
			onlinked={(id: number) => (session.guest ? nav.select(id, true) : nav.go('/tasks/' + id))}
			onmanageviews={session.guest || project.id! < 0
				? undefined
				: () => nav.go('/projects/' + project.id + '/settings/views?view=' + view.id)}
			onview={(v) => nav.go(lastView(session, project.id!, v.id!))}
			privateMode={masked}
			{paused}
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
	.recovery {
		padding-block: 10px;
	}
	dialog {
		width: min(390px, calc(100vw - 24px));
		color: var(--ink);
		background: var(--surface);
		border: 1px solid var(--line);
		padding: 12px;
	}
</style>
