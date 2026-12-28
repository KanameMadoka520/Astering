<script lang="ts">
	import { blockedMove } from './cards'
	import type { Card, Lane } from './hierarchy'
	import type { BoardModel } from './model.svelte'

	let { board, task, lane }: { board: BoardModel; task: Card; lane: Lane } = $props()
	let t = $derived(board.t)
	let busy = $derived(board.pending.has('task:' + task.id))
	let selected = $derived(lane.id)
	let target = $derived(board.lanes.find((candidate) => candidate.id === selected))
	let canMove = $derived(target && lane.id !== target.id && !blockedMove(board.props, task, lane.id, target))
	async function move() {
		if (!canMove || !target || busy || !board.editableDetail(task)) return
		const id = task.id
		const moved = await board.move(task, lane.id, target)
		if (moved && board.props.selection === id) board.rememberCard(id)
	}
</script>

<div class="column-picker">
	<label>
		{t('lane')}
		<select bind:value={selected} aria-disabled={busy}>
			{#each board.lanes as destination (destination.id)}
				{const blocked = $derived(blockedMove(board.props, task, lane.id, destination))}
				<option value={destination.id} disabled={!!blocked || (busy && destination.id !== selected)}>
					{destination.title}{#if blocked}
						· {t(blocked)}
					{:else if destination.id === board.props.view.done_bucket_id}
						· {t('doneLane')}{/if}
				</option>
			{/each}
		</select>
	</label>
	<button class="ba-control" aria-disabled={!canMove || busy} onclick={move}>
		{busy ? t('saving') : t('move')}
	</button>
</div>

<style>
	.column-picker,
	label {
		display: flex;
		align-items: center;
		gap: 8px;
		font-size: 0.875rem;
	}
	label,
	select {
		min-width: 0;
		flex: 1;
	}
	select {
		min-height: 36px;
		padding: 4px;
		font-size: 1rem;
		color: var(--ink);
		background: var(--surface);
		border: 1px solid var(--line);
	}
	[aria-disabled='true'] {
		opacity: 0.6;
		cursor: default;
	}
	@media (pointer: coarse), (max-width: 768px) {
		select,
		.ba-control {
			min-height: 44px;
		}
	}
</style>
