<script lang="ts">
	import { refreshTaskLists } from '../filters/access'
	import { commentPage, taskReactions } from './reader'
	import { createQuery } from '@tanstack/svelte-query'
	import { onDestroy } from 'svelte'
	import {
		MessageSquareText,
		SmilePlus,
		Send,
		Pencil,
		Trash2,
		ArrowDownUp,
		Search,
		RefreshCw,
	} from '@lucide/svelte'
	import * as api from '@sdk/sdk.gen'
	import type { TaskComment } from '@sdk/types.gen'
	import type { BoardModel } from '../board/model.svelte'
	import type { Card } from '../board/hierarchy'
	import type { Session } from '../core/session'
	import TaskBody from './TaskBody.svelte'

	let {
		session,
		task,
		board,
		allowComments = true,
	}: { allowComments?: boolean; session: Session; task: Card; board: BoardModel } = $props()
	let zh = $derived(board.props.lang === 'zh-CN')
	let enabled = $derived(board.editable(task))
	let page = $state(1),
		query = $state(''),
		term = $state(''),
		desc = $derived(board.account.newest),
		sorting = $state(false)
	let editing = $state.raw<TaskComment>(),
		text = $state(''),
		confirming = $state(0),
		picker = $state<number>()
	let issue = $state(''),
		busy = $state(false),
		notice = $state('')
	let formatting = $state(false)
	const life = new AbortController()
	onDestroy(() => life.abort())
	const comments = createQuery(() => ({
		...commentPage(session.client, task.id, page, desc, term),
		enabled: allowComments,
	}))
	const reactions = createQuery(() => taskReactions(session.client, task.id))
	let dirty = $derived(formatting && text !== (editing?.comment ?? ''))
	$effect(() => {
		if (!dirty && !busy) return
		return board.props.guard?.(
			(unloading) =>
				!unloading &&
				!busy &&
				window.confirm(zh ? '离开将放弃还没发出的评论，确定离开吗？' : 'Discard your unsent comment?'),
		)
	})
	async function sort() {
		if (busy || formatting || sorting) return
		desc = !desc
		page = 1
		if (session.guest) return
		issue = ''
		sorting = true
		try {
			const { store } = await import('../settings/service')
			if (!life.signal.aborted)
				await store(
					session,
					{ frontend_settings: { comment_sort_order: desc ? 'desc' : 'asc' } },
					life.signal,
				)
		} catch {
			if (!life.signal.aborted)
				issue = zh
					? '排序已切换，未能确认偏好保存。'
					: 'Order changed but saving this preference was not confirmed.'
		} finally {
			sorting = false
		}
	}
	function clear() {
		text = ''
		editing = undefined
		formatting = false
		issue = ''
	}
	async function run(action: () => Promise<unknown>, key = 'comments') {
		if (busy || !enabled || (key === 'comments' && !allowComments)) return
		issue = ''
		notice = ''
		busy = true
		picker = undefined
		confirming = 0
		try {
			await action()
			if (!session.signal.aborted) {
				await session.cache.invalidateQueries({ queryKey: [key, task.id] })
				if (key === 'comments') {
					void session.cache.invalidateQueries({ queryKey: ['task', task.id] })
					void refreshTaskLists(session.cache, task.project_id)
				}
			}
		} catch (error) {
			const status = (error as { status?: number })?.status
			issue =
				status === 409
					? zh
						? '评论已被更新。你的修改还在，请先复制内容再刷新。'
						: 'This comment changed. Copy your edits before refreshing.'
					: zh
						? '操作未确认，请先刷新核对。'
						: 'Action unconfirmed. Refresh to check before trying again.'
		} finally {
			busy = false
		}
	}
	function choose(row?: TaskComment) {
		if (busy || formatting) return
		notice = ''
		issue = ''
		text = row?.comment ?? ''
		editing = row
		formatting = true
	}
	function react(target: number, value: string, mine: boolean) {
		const path = {
			entitykind: target ? ('comments' as const) : ('tasks' as const),
			entityid: target || task.id,
		}
		return run(
			() =>
				(mine ? api.reactionsDelete : api.reactionsCreate)({
					client: session.client,
					signal: life.signal,
					path,
					body: { value },
				}),
			target ? 'comments' : 'task-reactions',
		)
	}
	function send() {
		if (!text.trim()) return
		const editingId = editing?.id
		return run(async () => {
			const args = { signal: life.signal, client: session.client }
			if (editingId)
				await api.patchTaskCommentsRead({
					...args,
					path: { task: task.id, commentid: editingId },
					body: [
						{ op: 'test', path: '/comment', value: editing?.comment ?? '' },
						{ op: 'replace', path: '/comment', value: text },
					],
				})
			else {
				const { data } = await api.taskCommentsCreate({
					...args,
					path: { task: task.id },
					body: { comment: text },
				})
				if (!data.id) throw Error('Missing receipt')
				query = term = ''
				page = desc ? 1 : Math.max(1, Math.ceil(((comments.data?.total ?? 0) + 1) / 12))
			}
			clear()
			notice = editingId ? (zh ? '评论已更新' : 'Comment updated') : zh ? '评论已发布' : 'Comment posted'
		})
	}
	function remove(id: number) {
		return run(async () => {
			await api.taskCommentsDelete({
				client: session.client,
				path: { task: task.id, commentid: id },
				signal: life.signal,
			})
			if (page > 1 && comments.data?.items?.length === 1) page--
			notice = zh ? '已删除评论' : 'Comment deleted'
		})
	}
	function search(event: SubmitEvent) {
		event.preventDefault()
		term = query.trim()
		page = 1
	}
	function time(iso: string) {
		const at = new Date(iso)
		if (!Number.isFinite(at.getTime())) return '—'
		return at.toLocaleString(board.props.lang, { dateStyle: 'medium', timeStyle: 'short' })
	}
</script>

{#snippet replies(target: number, values: TaskComment['reactions'])}
	<div class="responses">
		{#each Object.entries(values ?? {}) as [emoji, users] (emoji)}
			{const mine = $derived(!!users?.some((u) => u.id === session.user.id))}
			<button
				class="ba-control"
				title={users?.map((u) => u.name || u.username).join(' · ')}
				disabled={busy || !enabled || !!session.guest}
				aria-pressed={mine}
				onclick={() => react(target, emoji, mine)}
			>
				{emoji}
				{users?.length}
			</button>
		{/each}
		{#if enabled && !session.guest}
			<button
				class="ba-control"
				aria-expanded={picker === target}
				aria-label={target ? (zh ? '回应评论' : 'React to comment') : zh ? '回应任务' : 'React to task'}
				disabled={busy}
				onclick={() => (picker = picker === target ? undefined : target)}
			>
				<SmilePlus size={16} />
			</button>
		{/if}
		{#if picker === target && enabled}
			{#each ['👍', '❤️', '⭐', '👏', '🎉', '👀', '✅', '🤔'] as emoji}
				<button
					class="ba-control"
					onclick={() => react(target, emoji, !!values?.[emoji]?.some((u) => u.id === session.user.id))}
				>
					{emoji}
				</button>
			{/each}
		{/if}
	</div>
{/snippet}
{#snippet composer()}
	<div class="entry">
		{#await import('./AttachmentEditor.svelte')}
			<span role="status">{zh ? '正在加载编辑器…' : 'Loading editor…'}</span>
		{:then editor}
			<editor.default
				{task}
				{session}
				initial={editing?.comment ?? ''}
				lang={board.props.lang}
				disabled={busy}
				label={zh ? '评论正文' : 'Comment text'}
				change={(v) => (text = v)}
			/>
		{:catch}
			<span role="alert">
				{zh ? '编辑器未能加载，请稍后重试。' : 'Could not load the editor. Please try again.'}
			</span>
		{/await}
		<div class="actions">
			<button class="ba-control" disabled={busy} onclick={clear}>{zh ? '取消' : 'Cancel'}</button>
			<button class="ba-control ba-solid" disabled={busy || !dirty || !text.trim()} onclick={send}>
				<Send size={14} />{editing ? (zh ? '保存评论' : 'Save comment') : zh ? '发布评论' : 'Post comment'}
			</button>
		</div>
	</div>
{/snippet}

<section aria-label={zh ? '讨论' : 'Discussion'} class="discussion">
	<div class="head">
		{#if allowComments}<h4>
				<MessageSquareText size={17} />{zh ? '讨论' : 'Discussion'}
				{comments.data?.total ?? ''}
			</h4>{:else}<h4>{zh ? '任务回应' : 'Task reactions'}</h4>{/if}
		<div class="actions">
			{#if allowComments}<button class="ba-control" disabled={busy || formatting || sorting} onclick={sort}>
					<ArrowDownUp size={14} />{desc
						? zh
							? '最新优先'
							: 'Newest first'
						: zh
							? '最早优先'
							: 'Oldest first'}
				</button>{/if}
			<button
				class="ba-control"
				aria-label={zh ? '刷新讨论' : 'Reload discussion'}
				disabled={busy}
				onclick={() => {
					if (allowComments) void comments.refetch()
					void reactions.refetch()
				}}
			>
				<RefreshCw size={14} />
			</button>
		</div>
	</div>
	{#if reactions.isError}<p class="ba-issue">{zh ? '任务回应加载失败' : 'Cannot load task reactions'}</p>
	{:else if reactions.data}{@render replies(0, reactions.data)}{/if}
	{#if issue}<p role="alert" class="ba-issue">{issue}</p>{/if}
	{#if notice}<span role="status">{notice}</span>{/if}
	{#if allowComments}
		{#if (comments.data?.total ?? 0) > 5 || query || term}
			<form onsubmit={search}>
				<input
					type="search"
					aria-label={zh ? '搜索评论' : 'Search comments'}
					placeholder={zh ? '搜索评论' : 'Search comments'}
					bind:value={query}
					disabled={busy || formatting}
				/><button class="ba-control" aria-label={zh ? '查找' : 'Find'} disabled={busy || formatting}>
					<Search size={16} />
				</button>
				{#if term}<button
						type="button"
						class="ba-control"
						disabled={busy || formatting}
						onclick={() => {
							query = term = ''
							page = 1
						}}
					>
						{zh ? '清除' : 'Clear'}
					</button>{/if}
			</form>
		{/if}
		{#if enabled}
			{#if formatting && !editing}{@render composer()}
			{:else if !formatting}<button class="ba-control write" disabled={busy} onclick={() => choose()}>
					<Pencil size={14} />{zh ? '写评论' : 'Write a comment'}
				</button>{/if}
		{/if}

		{#if comments.isError}<p role="alert">
				{zh ? '无法获取评论，请检查权限或刷新。' : 'Could not load comments. Check access or refresh.'}
			</p>
		{:else if !comments.data}<p role="status">{zh ? '正在加载评论…' : 'Loading comments…'}</p>
		{:else}
			{#each comments.data.items ?? [] as row (row.id)}
				{#if row.id}
					{const own = $derived(enabled && row.author?.id === session.user.id)}
					{const id = $derived(row.id)}
					<article>
						<div class="head">
							<strong>{row.author?.name || row.author?.username || '—'}</strong>
							{#if row.created}<time datetime={row.created}>{time(row.created)}</time>{/if}
						</div>
						{#if editing?.id === id && enabled}{@render composer()}
						{:else}
							<TaskBody {session} {task} lang={board.props.lang} html={row.comment ?? ''} />
							<div class="head">
								{@render replies(id, row.reactions)}
								{#if own && !formatting}
									<div class="actions">
										{#if confirming === id}
											<button class="ba-control" disabled={busy} onclick={() => (confirming = 0)}>
												{zh ? '取消' : 'Cancel'}
											</button>
											<button class="ba-control danger" disabled={busy} onclick={() => remove(id)}>
												{zh ? '确认删除' : 'Confirm deletion'}
											</button>
										{:else}
											{#if !/<(input|video|audio|iframe)\b/i.test(row.comment ?? '')}
												<button
													class="ba-control"
													disabled={busy}
													aria-label={zh ? '编辑评论' : 'Edit comment'}
													onclick={() => choose(row)}
												>
													<Pencil size={14} />
												</button>
											{/if}
											<button
												class="ba-control"
												disabled={busy}
												aria-label={zh ? '删除评论' : 'Delete comment'}
												onclick={() => (confirming = id)}
											>
												<Trash2 size={14} />
											</button>
										{/if}
									</div>
								{/if}
							</div>
						{/if}
					</article>
				{/if}
			{:else}
				<p class="muted">
					{term ? (zh ? '未找到匹配的评论' : 'No matching comments') : zh ? '还没有评论' : 'No comments yet'}
				</p>
			{/each}
			{#if page > 1 || (comments.data.total_pages ?? 0) > 1}
				<div class="head">
					<button class="ba-control" disabled={page <= 1 || busy || formatting} onclick={() => page--}>
						{zh ? '上一页' : 'Previous'}
					</button>
					<span>{page} / {comments.data.total_pages}</span>
					<button
						class="ba-control"
						disabled={page >= (comments.data.total_pages ?? 1) || busy || formatting}
						onclick={() => page++}
					>
						{zh ? '下一页' : 'Next'}
					</button>
				</div>
			{/if}
		{/if}
	{/if}
</section>

<style>
	.discussion {
		border-top: 1px solid var(--line);
		margin-top: 20px;
		padding: 14px 0 30px;
		font-size: 0.88rem;
		min-width: 0;
		overflow-wrap: anywhere;
	}
	h4,
	.actions,
	.responses,
	.head,
	form {
		display: flex;
		align-items: center;
		gap: 6px;
		flex-wrap: wrap;
		min-width: 0;
	}
	h4 {
		margin: 0;
		font-size: 1rem;
	}
	.head {
		justify-content: space-between;
	}
	.responses,
	.actions {
		gap: 4px;
	}
	article,
	.entry {
		border-top: 1px dashed var(--line);
		padding: 12px 0;
		margin-top: 8px;
		min-width: 0;
	}
	.entry .actions {
		justify-content: flex-end;
		margin-top: 8px;
	}
	.write {
		width: 100%;
		margin: 12px 0;
		justify-content: flex-start;
	}
	.responses,
	form {
		margin-top: 6px;
	}
	time,
	.muted {
		color: var(--muted);
		font-size: 0.8rem;
	}
	button[aria-pressed='true'] {
		background: var(--ink);
		color: var(--paper);
	}
	.danger {
		color: var(--error);
	}
	input {
		min-width: 80px;
		flex: 1;
		background: var(--paper);
		color: var(--ink);
		border: 1px solid var(--line);
		min-height: 40px;
		padding: 6px;
	}
	.responses button {
		max-width: 100%;
		overflow-wrap: anywhere;
		white-space: normal;
	}
	@media (pointer: coarse) {
		.discussion .ba-control {
			min-height: 44px;
			min-width: 44px;
		}
	}
</style>
