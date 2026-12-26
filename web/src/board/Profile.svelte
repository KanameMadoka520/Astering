<script lang="ts">
	import type { BoardModel } from './model.svelte'

	let { board }: { board: BoardModel } = $props()
	let completed = $derived.by(() => {
		let done = 0
		for (const { task } of board.index.loaded.values()) {
			if (task.done) done++
		}
		return done
	})
	let total = $derived(board.index.loaded.size)
	let label = $derived(board.t('complete') + ' ' + completed + ' / ' + board.t('loaded') + ' ' + total)
</script>

<button
	class="ba-control strip"
	title={label}
	aria-label={label}
	onclick={() => (board.tool = { kind: 'info' })}
>
	<span>{board.t('complete')}</span>
	<strong>{completed}<i>/</i>{total}</strong>
	<div class="gauge" aria-hidden="true">
		<div style:width={(100 * completed) / (total || 1) + '%'}></div>
	</div>
</button>

<style>
	.ba-control.strip {
		display: grid;
		grid-template-columns: auto auto;
		grid-template-rows: auto 5px;
		gap: 2px 9px;
		line-height: 1;
		font-size: 0.75rem;
		padding: 4px 8px;
		min-width: 120px;
		margin-right: 1.2cqi;
		color: var(--muted);
	}
	span {
		text-align: start;
		white-space: nowrap;
	}
	i {
		font-weight: 400;
		font-style: normal;
		color: var(--muted);
		margin: 0 0.16rem;
	}
	strong {
		color: var(--ink);
		text-align: end;
		font: 760 0.8125rem var(--ba-mono);
		letter-spacing: -0.05em;
	}
	.gauge {
		grid-column: 1 / -1;
		width: 100%;
		height: 5px;
		background-color: var(--line);
		mask-image: repeating-linear-gradient(-60deg, black 0 4px, transparent 4px 5px);
	}
	.gauge div {
		height: 100%;
		background-color: var(--blue);
	}
	@container board (max-width: 1160px) or (max-width: 73rem) {
		.ba-control.strip {
			display: none;
		}
	}
</style>
