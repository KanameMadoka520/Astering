<script lang="ts">
	import { CornerUpLeft } from '@lucide/svelte'
	import type { BoardModel } from '../board/model.svelte'
	import type { Card } from '../board/hierarchy'

	let { board, task }: { board: BoardModel; task: Card } = $props()
	let zh = $derived(board.props.lang === 'zh-CN')
	let expanded = $state(false)
	let parents = $derived(
		[...(board.index.parents.get(task.id) ?? [])].flatMap((id) => {
			const parent = board.index.known.get(id)
			return parent?.title ? [parent] : []
		}),
	)

	function open(parent: Card) {
		if (board.mask || board.closed || board.props.session?.signal.aborted || !parents.includes(parent)) return
		board.rememberCard(task.id)
		if (parent.project_id && parent.project_id !== task.project_id && board.props.onlinked) {
			board.props.onlinked(parent.id)
		} else {
			board.props.onselect(parent.id)
		}
	}
</script>

{#snippet link(parent: Card)}
	<button class="ba-control parent" onclick={() => open(parent)}>
		<CornerUpLeft size={13} aria-hidden="true" />
		<span>{zh ? '上级任务：' : 'Parent: '}{parent.title}</span>
	</button>
{/snippet}

{#if parents.length === 1}
	{@render link(parents[0])}
{:else if parents.length > 1}
	<details data-parents bind:open={expanded}>
		<summary>{zh ? '上级任务' : 'Parents'} · {parents.length}</summary>
		{#if expanded}
			<div class="links">
				{#each parents as parent (parent.id)}
					{@render link(parent)}
				{/each}
			</div>
		{/if}
	</details>
{/if}

<style>
	details,
	.parent {
		max-inline-size: 100%;
		min-inline-size: 0;
		font-size: 0.8rem;
	}
	summary,
	.parent {
		cursor: pointer;
		line-height: 1.35;
		overflow-wrap: anywhere;
	}
	summary {
		align-content: center;
		color: var(--ink);
		inline-size: fit-content;
		padding-inline: 5px;
	}
	.parent {
		min-block-size: 26px;
		text-align: start;
		white-space: normal;
	}
	.parent :global(svg) {
		flex: none;
	}
	.links {
		display: flex;
		flex-wrap: wrap;
		gap: 4px;
	}
	@media (pointer: coarse) {
		summary,
		.parent {
			min-block-size: 44px;
		}
	}
</style>
