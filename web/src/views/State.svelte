<script lang="ts">
	import { Check, CalendarCheck, LoaderCircle } from '@lucide/svelte'
	import { completed } from '../board/cards'
	import type { BoardModel } from '../board/model.svelte'
	import type { Card } from '../board/hierarchy'
	let { board, task, description }: { board: BoardModel; task: Card; description?: string } = $props()
	let t = $derived(board.t)
	let routine = $derived(task.routine?.enabled)
	let done = $derived(completed(task))
	let key = $derived('task:' + task.id)
	let pending = $derived(board.pending.has(key))
	let locked = $derived(
		!board.editable(task) || (routine && (task.routine?.paused || !board.props.oncheckin)),
	)
	let label = $derived(
		locked
			? t(done ? 'complete' : 'incomplete')
			: routine
				? t(done ? 'uncheck' : 'checkin')
				: t(done ? 'reopen' : 'done'),
	)
</script>

<button
	class={['state', { done }]}
	aria-label={label}
	aria-describedby={description}
	aria-pressed={done}
	title={label}
	disabled={pending || locked}
	onclick={() => board.toggle(task)}
>
	<span>
		{#if pending}<LoaderCircle size={16} />{:else if routine}<CalendarCheck size={15} />{:else if done}<Check
				size={15}
				strokeWidth={3}
			/>{/if}
	</span>
</button>

<style>
	.state {
		display: grid;
		place-items: center;
		min-width: 36px;
		min-height: 36px;
	}
	.state span {
		width: 20px;
		height: 20px;
		border: 1px solid var(--muted);
		display: grid;
		place-items: center;
	}
	.state.done span {
		background-color: var(--ink);
		color: var(--surface);
		border-color: var(--ink);
	}
	.state:disabled {
		cursor: default;
	}
	.state:enabled:hover span {
		border-color: var(--blue);
		box-shadow: 0 0 0 2px var(--blue);
	}
	@media (pointer: coarse), (max-width: 640px) {
		.state {
			min-width: 44px;
			min-height: 44px;
		}
	}
</style>
