<script lang="ts">
	import { createInfiniteQuery } from '@tanstack/svelte-query'
	import { wellnessHistory, wellnessRemoveComment } from '@sdk/sdk.gen'
	import type { WellnessHistory } from '@sdk/types.gen'
	import { ChevronDown, MessagesSquare, Trash2 } from '@lucide/svelte'
	import Modal from '../drive/Modal.svelte'
	import { explain, stamp } from './model'
	import type { Journal } from './types'
	let { journal }: { journal: Journal } = $props()
	let zh = $derived(journal.lang === 'zh-CN')
	let expanded = $state(false),
		confirm = $state<number>(),
		removing = $state(false),
		error = $state('')
	const history = createInfiniteQuery(() => ({
		queryKey: ['wellness', 'my-comments'],
		enabled: expanded,
		gcTime: 0,
		staleTime: 0,
		refetchInterval: expanded ? 25000 : (false as const),
		initialPageParam: undefined as number | undefined,
		queryFn: async ({ signal, pageParam }: { signal: AbortSignal; pageParam?: number }) => {
			const { data } = await wellnessHistory({
				client: journal.session.client,
				query: { before_id: pageParam },
				signal,
			})
			journal.session.check()
			signal.throwIfAborted()
			return data
		},
		getNextPageParam: (last: WellnessHistory) => (last.more ? last.items.at(-1)?.id : undefined),
	}))
	async function remove() {
		if (!confirm || removing) return
		removing = true
		error = ''
		try {
			await wellnessRemoveComment({ client: journal.session.client, path: { id: confirm } })
			confirm = undefined
			journal.refresh()
			journal.notice(zh ? '评论已删除' : 'Comment deleted')
		} catch (e) {
			error = explain(e, zh)
		} finally {
			removing = false
		}
	}
</script>

<section class="wj-card wj-form">
	<button class="wj-group-name" aria-expanded={expanded} onclick={() => (expanded = !expanded)}>
		<MessagesSquare size={18} />
		<h2>{zh ? '我的评论' : 'My comments'}</h2>
		<ChevronDown size={18} />
	</button>
	<small>
		{zh
			? '即使对方已取消分享，你也能在这里删除自己发起的评论和阿罗娜分析。'
			: 'You can remove your own comments and analyses here, even after sharing ends.'}
	</small>
	{#if expanded}
		{#if history.isError}
			<button class="wj-btn" onclick={() => history.refetch()}>{zh ? '重新读取' : 'Reload'}</button>
		{:else if history.isPending || history.isRefetching}
			<p role="status">{zh ? '正在读取…' : 'Loading…'}</p>
		{:else}
			{#each history.data?.pages.flatMap((page) => page.items) ?? [] as comment (comment.id)}
				<div class="wj-my-comment">
					<div>
						<b>
							{comment.kind === 'arona'
								? (zh ? '阿罗娜 · ' : 'Arona · ') + comment.model
								: zh
									? '我的留言'
									: 'My comment'}
						</b>
						<small>{stamp(comment.created_at, journal.settings.timezone, zh)}</small>
						<p>{comment.body ?? (zh ? '对方已停止分享，内容不可见。' : 'This entry is no longer shared.')}</p>
					</div>
					<button
						class="wj-icon delete"
						aria-label={zh ? '删除评论' : 'Delete comment'}
						onclick={() => {
							confirm = comment.id
							error = ''
						}}
					>
						<Trash2 size={16} />
					</button>
				</div>
			{:else}<p>{zh ? '还没有发表过评论。' : 'You have no comments yet.'}</p>{/each}
			{#if history.hasNextPage}
				<button class="wj-link" onclick={() => history.fetchNextPage()} disabled={history.isFetching}>
					{zh ? '更早的评论' : 'Older comments'}
				</button>
			{/if}
		{/if}
	{/if}
</section>
{#if confirm}
	<Modal
		title={zh ? '删除自己发布的评论？' : 'Delete your comment?'}
		kicker="WELLNESS / COMMENTS"
		lang={journal.lang}
		close={() => (confirm = undefined)}
		locked={removing}
	>
		<p>
			{zh
				? '这条评论会从原记录中移除，删除后不能恢复。'
				: 'It will be permanently removed from the original entry.'}
		</p>
		{#if error}<p class="wj-feedback error" role="alert">{error}</p>{/if}
		{#snippet footer()}
			<button class="wj-btn" disabled={removing} onclick={() => (confirm = undefined)}>
				{zh ? '取消' : 'Cancel'}
			</button>
			<button class="wj-btn danger" disabled={removing} onclick={remove}>
				{zh ? '确认删除' : 'Delete permanently'}
			</button>
		{/snippet}
	</Modal>
{/if}
