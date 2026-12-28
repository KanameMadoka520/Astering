<script lang="ts">
	import { GitBranch } from '@lucide/svelte'
	import type { BoardModel } from './model.svelte'
	import type { Card } from './hierarchy'

	let { board, task, open }: { board: BoardModel; task: Card; open: (task: Card) => void } = $props()
	let members = $derived(board.index.children.get(task.id))
	let progress = $derived(board.index.progress.get(task.id))
	let limit = $state(8)
	let expanded = $state(false)
	let zh = $derived(board.props.lang === 'zh-CN')
	let shown = $derived(expanded ? [...(members ?? [])].slice(0, limit) : [])

	function show(child: Card) {
		if (board.mask) return
		if (child.project_id && child.project_id !== task.project_id && board.props.onlinked)
			board.props.onlinked(child.id)
		else open(child)
	}
</script>

{#if progress && !board.mask}
	<details bind:open={expanded} class="subtasks-preview">
		<summary>
			<GitBranch size={13} />
			{board.t('allChildren')}
			{progress.done}/{progress.total}
		</summary>
		{#if expanded}
			<ul>
				{#each shown as id (id)}
					{const child = $derived(board.index.known.get(id))}
					{#if child}
						<li>
							<button
								class={['ba-control', { done: child.done }]}
								aria-label={(child.done ? (zh ? '已完成 · ' : 'Completed · ') : '') + child.title}
								onclick={() => show(child)}
							>
								{child.title}
							</button>
						</li>
					{/if}
				{/each}
			</ul>
			{#if progress.total > limit}
				<button class="ba-control" onclick={() => (limit += 24)}>
					{zh ? '显示更多子任务' : 'Show more subtasks'} · {progress.total - limit}
				</button>
			{/if}
		{/if}
	</details>
{/if}

<style>
	details {
		font-size: 0.8rem;
		color: var(--muted);
	}
	summary {
		inline-size: fit-content;
		cursor: pointer;
		padding-block: 4px;
	}
	summary :global(svg) {
		vertical-align: middle;
	}
	ul {
		display: grid;
		gap: 4px;
		margin: 4px 0;
		padding-inline-start: 14px;
	}
	button {
		max-inline-size: 100%;
		text-align: start;
		overflow-wrap: anywhere;
		white-space: normal;
	}
	.done {
		text-decoration: line-through;
	}
	@media (pointer: coarse) {
		summary {
			min-height: 44px;
			align-content: center;
		}
	}
</style>
