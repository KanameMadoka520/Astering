<script lang="ts">
	import type { Snippet } from 'svelte'
	let { prefer, summary, children }: { prefer: boolean; summary: string; children: Snippet } = $props()
	let chosen = $state<boolean>()
	const open = $derived(chosen ?? prefer)
</script>

<details
	{open}
	ontoggle={(e) => {
		if (e.currentTarget.open !== open) chosen = e.currentTarget.open
	}}
>
	<summary>{summary}</summary>
	{#if open}{@render children()}{/if}
</details>

<style>
	summary {
		padding: 7px 0;
		cursor: pointer;
		line-height: 1.5;
		color: var(--muted);
		overflow-wrap: anywhere;
		font-size: 0.83rem;
	}
	summary:hover {
		color: var(--ink);
	}
	@media (pointer: coarse) {
		summary {
			min-height: 44px;
			padding-block: 12px;
		}
	}
</style>
