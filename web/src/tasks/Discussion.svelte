<script lang="ts">
	import { localize } from '../i18n/messages.svelte'
	import { openView } from '../core/viewLoader'
	import ReadOnlyDraft from './ReadOnlyDraft.svelte'
	import { taskDraft } from './drafts'
	import { toggleItem } from './checklist'
	import { refreshTaskLists } from '../filters/access'
	import { commentPage, taskReactions } from './reader'
	import { createQuery } from '@tanstack/svelte-query'
	import { onDestroy } from 'svelte'
	import {
		MessageSquareText,
		Quote,
		Link2,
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
	import { Failure, type Session } from '../core/session'
	import Reference from './Reference.svelte'
	import TaskBody from './TaskBody.svelte'

	let {
		session,
		task,
		board,
		allowComments = true,
	}: { allowComments?: boolean; session: Session; task: Card; board: BoardModel } = $props()
	let container = $state<HTMLElement>()
	let reference = $state<Reference>()
	let link = $state('')
	async function copy(id: number) {
		if (session.guest || !Number.isSafeInteger(id)) return
		const path = location.origin + '/tasks/' + task.id + '#comment-' + id
		try {
			await navigator.clipboard.writeText(path)
			notice = zh ? '评论链接已复制' : 'Comment link copied'
			link = ''
		} catch {
			link = path
		}
	}
	let zh = $derived(board.props.lang === 'zh-CN')
	let enabled = $derived(board.editableDetail(task))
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
	let formatting = $state(false),
		draft = $state.raw<ReturnType<typeof taskDraft>>(),
		initial = $state(''),
		recovered = $state(false),
		memory = $state(false),
		conflict = $state(false)
	const life = new AbortController()
	onDestroy(() => life.abort())
	const comments = createQuery(() => ({
		...commentPage(session.client, task.id, page, desc, term),
		enabled: allowComments,
	}))
	let changedRow = $derived(editing?.id ? comments.data?.items?.find((r) => r.id === editing?.id) : null)
	const reactions = createQuery(() => taskReactions(session.client, task.id))
	let dirty = $derived(formatting && text !== (editing?.comment ?? ''))
	$effect(() => {
		if (!enabled && dirty) initial = text
	})
	$effect(() => {
		if (!dirty && !busy) return
		return board.props.guard?.(
			(unloading) =>
				!unloading &&
				!busy &&
				window.confirm(
					memory || session.guest
						? zh
							? '离开将放弃还没发出的评论，确定离开吗？'
							: 'Discard your unsent comment?'
						: zh
							? '本机将保留未发出的草稿，确定离开吗？'
							: 'Leave and keep the unsent draft on this device?',
				),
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
	function type(value: string) {
		text = value
		memory = !session.guest && !draft?.write(value === (editing?.comment ?? '') ? null : value)
	}
	function discard() {
		if (!window.confirm(zh ? '丢弃本机保存的评论草稿？' : 'Discard the local comment draft?')) return
		draft?.write(null)
		clear()
	}
	function clear() {
		draft = undefined
		conflict = false
		recovered = false
		memory = false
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
			if ((error as { status?: number })?.status === 403 || (error as { status?: number })?.status === 404)
				void session.cache.invalidateQueries({ queryKey: ['task', task.id] }, { cancelRefetch: false })
			if (error instanceof Failure && error.status === 422 && error.detail === 'comment_detached_images') {
				// Refresh the choices and existing comments, without replacing the unsent draft.
				void session.cache.invalidateQueries({ queryKey: ['task', task.id] })
				void session.cache.invalidateQueries({ queryKey: ['comments', task.id] })
				issue = zh
					? '图片附件已移除，草稿还在。请选择其他图片或输入文字后再发布。'
					: 'The attachment was removed. Your draft is still here. Choose another image or add text before posting.'
				return
			}
			const patchConflict = (error as { patchConflict?: boolean })?.patchConflict
			if (patchConflict) {
				conflict = !!editing
				void comments.refetch()
			}
			issue = patchConflict
				? zh
					? '评论已被更新。请核对服务器版本后再修改。'
					: 'This comment changed. Review the saved version first.'
				: zh
					? '操作未确认，请先刷新核对。'
					: 'Action unconfirmed. Refresh to check before trying again.'
		} finally {
			busy = false
		}
	}
	function choose(row?: TaskComment, quote?: TaskComment) {
		if (busy || formatting) return
		notice = ''
		issue = ''
		draft = taskDraft(session, task.id, row?.id ?? 0)
		recovered = draft?.text !== null && draft?.text !== undefined
		editing = row
		text = initial = draft?.text ?? row?.comment ?? ''
		if (quote?.id) {
			if (
				recovered &&
				!window.confirm(zh ? '将引用插入本机草稿开头？' : 'Insert this quote before the saved draft?')
			)
				return
			const t = document.createElement('template')
			t.innerHTML = quote.comment ?? ''
			for (const node of t.content.querySelectorAll('script,style,svg')) node.remove()
			for (const node of t.content.querySelectorAll<HTMLElement>('mention-user'))
				node.replaceWith('@' + (node.dataset.id ?? '?'))
			const block = document.createElement('blockquote')
			block.dataset.commentId = String(quote.id)
			const paragraph = document.createElement('p')
			const content = t.content.textContent?.trim() || '▧'
			paragraph.textContent = content.length > 600 ? content.slice(0, 600) + '…' : content
			block.append(paragraph)
			initial = block.outerHTML + (initial || '<p></p>')
			type(initial)
		}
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
	function toggle(row: TaskComment, index: number, checked: boolean) {
		if (!row.id || row.author?.id !== session.user.id || !enabled || busy || formatting) return
		const comment = toggleItem(row.comment ?? '', index, checked)
		if (comment === undefined) return
		return run(() =>
			api.patchTaskCommentsRead({
				client: session.client,
				signal: life.signal,
				path: { task: task.id, commentid: row.id! },
				body: [
					{ op: 'test', path: '/comment', value: row.comment ?? '' },
					{ op: 'replace', path: '/comment', value: comment },
				],
			}),
		)
	}
	function send() {
		if (!text.trim()) return
		if (conflict) {
			if (!changedRow || changedRow.author?.id !== session.user.id || comments.isFetching || comments.isError)
				return
			if (
				!window.confirm(zh ? '确认用你的草稿更新当前评论？' : 'Update this comment with the reviewed draft?')
			)
				return
			editing = changedRow
		}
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
			draft?.acknowledge(text)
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
		{#if recovered}<p role="status">
				{zh ? '已恢复本机草稿，核对后再提交。' : 'Local draft restored. Review it before submitting.'}
			</p>{/if}
		{#if memory}<p role="alert">
				{zh
					? '本机草稿无法更新。离开前请复制内容。'
					: 'Could not save this draft locally. Copy the text before leaving.'}
			</p>{/if}
		{#if conflict || (recovered && editing)}
			<strong>{zh ? '服务器版本' : 'Saved version'}</strong>
			{#if changedRow}<TaskBody {session} {task} lang={board.props.lang} html={changedRow.comment ?? ''} />
			{:else}<p>
					{zh
						? '未找到原评论。请先复制草稿。'
						: 'Could not find the original comment. Copy your draft first.'}
				</p>{/if}
			<strong>{zh ? '你的草稿' : 'Your draft'}</strong>
		{/if}
		{#await openView('tasks/AttachmentEditor', () => import('./AttachmentEditor.svelte'))}
			<span role="status">{zh ? '正在加载编辑器…' : 'Loading editor…'}</span>
		{:then editor}
			<editor.default
				{task}
				{session}
				{initial}
				lang={board.props.lang}
				disabled={busy}
				label={zh ? '评论正文' : 'Comment text'}
				change={type}
			/>
		{:catch}
			<span role="alert">
				{zh ? '编辑器未能加载，请稍后重试。' : 'Could not load the editor. Please try again.'}
			</span>
		{/await}
		{#if issue}<p role="alert" class="ba-issue">{issue}</p>{/if}
		<div class="actions">
			<button class="ba-control" disabled={busy} onclick={clear}>{localize('misc.cancel', zh ? '取消' : 'Cancel')}</button>
			{#if dirty && draft}<button class="ba-control danger" disabled={busy} onclick={discard}>
					{zh ? '放弃草稿' : 'Discard draft'}
				</button>{/if}
			<button
				class="ba-control ba-solid"
				disabled={busy ||
					!dirty ||
					!text.trim() ||
					(conflict && (!changedRow || comments.isFetching || comments.isError))}
				onclick={send}
			>
				<Send size={14} />{editing
					? localize('misc.save', zh ? '保存评论' : 'Save comment')
					: localize('task.comment.comment', zh ? '发布评论' : 'Post comment')}
			</button>
		</div>
	</div>
{/snippet}

<section aria-label={localize('task.comment.title', zh ? '讨论' : 'Discussion')} class="discussion" bind:this={container}>
	<div class="head">
		{#if allowComments}<h4>
				<MessageSquareText size={17} />{localize('task.comment.title', zh ? '讨论' : 'Discussion')}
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
					if (allowComments) void session.cache.invalidateQueries({ queryKey: ['comments', task.id] })
					void reactions.refetch()
				}}
			>
				<RefreshCw size={14} />
			</button>
		</div>
	</div>
	{#if reactions.isError}<p class="ba-issue">{zh ? '任务回应加载失败' : 'Cannot load task reactions'}</p>
	{:else if reactions.data}{@render replies(0, reactions.data)}{/if}
	{#if issue && (!formatting || !enabled)}<p role="alert" class="ba-issue">{issue}</p>{/if}
	{#if notice}<span role="status">{notice}</span>{/if}
	{#if allowComments}
		<Reference {container} {session} {task} lang={board.props.lang} bind:this={reference} />
		{#if link}<input
				aria-label={zh ? '评论链接' : 'Comment link'}
				readonly
				value={link}
				onfocus={(e) => e.currentTarget.select()}
			/>{/if}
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
		{#if !enabled && dirty && !board.mask && board.props.detail?.id === task.id}
			<ReadOnlyDraft {zh} html={text} disabled={busy} {discard} />
		{:else if enabled}
			{#if formatting && (!editing || !changedRow || comments.isError)}{@render composer()}
			{:else if !formatting}<button class="ba-control write" disabled={busy} onclick={() => choose()}>
					<Pencil size={14} />{localize('task.comment.comment', zh ? '写评论' : 'Write a comment')}
				</button>{/if}
		{/if}

		{#if comments.isError}<p role="alert">
				{zh ? '无法获取评论，请检查权限或刷新。' : 'Could not load comments. Check access or refresh.'}
			</p>
		{:else if !comments.data}
			<p role="status">{localize('task.comment.loading', zh ? '正在加载评论…' : 'Loading comments…')}</p>
		{:else}
			{#each comments.data.items ?? [] as row (row.id)}
				{#if row.id}
					{const own = $derived(enabled && row.author?.id === session.user.id)}
					{const id = $derived(row.id)}
					<article tabindex="-1" data-comment={id}>
						<div class="head">
							<strong>{row.author?.name || row.author?.username || '—'}</strong>
							{#if row.created}<time datetime={row.created}>{time(row.created)}</time>{/if}
						</div>
						{#if editing?.id === id && enabled}{@render composer()}
						{:else}
							<TaskBody
								{session}
								{task}
								lang={board.props.lang}
								html={row.comment ?? ''}
								original={(id) => void reference?.reveal(id)}
								change={own && !formatting && !busy
									? (index, value) => void toggle(row, index, value)
									: undefined}
							/>
							<div class="head">
								{@render replies(id, row.reactions)}
								{#if !session.guest}<button
										class="ba-control"
										aria-label={localize('task.comment.permalink', zh ? '复制评论链接' : 'Copy comment link')}
										onclick={() => copy(id)}
									>
										<Link2 size={14} />
									</button>{/if}
								{#if enabled && !formatting}<button
										class="ba-control"
										disabled={busy}
										aria-label={zh ? '引用评论' : 'Quote comment'}
										onclick={() => choose(undefined, row)}
									>
										<Quote size={14} />
									</button>{/if}
								{#if own && !formatting}
									<div class="actions">
										{#if confirming === id}
											<button class="ba-control" disabled={busy} onclick={() => (confirming = 0)}>
												{localize('misc.cancel', zh ? '取消' : 'Cancel')}
											</button>
											<button class="ba-control danger" disabled={busy} onclick={() => remove(id)}>
												{zh ? '确认删除' : 'Confirm deletion'}
											</button>
										{:else}
											{#if !/<(video|audio|iframe)\b/i.test(row.comment ?? '')}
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
												aria-label={localize('task.comment.delete', zh ? '删除评论' : 'Delete comment')}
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
						{localize('misc.previous', zh ? '上一页' : 'Previous')}
					</button>
					<span>{page} / {comments.data.total_pages}</span>
					<button
						class="ba-control"
						disabled={page >= (comments.data.total_pages ?? 1) || busy || formatting}
						onclick={() => page++}
					>
						{localize('misc.next', zh ? '下一页' : 'Next')}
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
	article:focus {
		outline: 2px solid var(--blue);
		outline-offset: 3px;
	}
	input[readonly] {
		width: 100%;
		margin-block: 0.5rem;
	}
</style>
