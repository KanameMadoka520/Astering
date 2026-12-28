<script lang="ts">
	import { CircleCheck, X } from '@lucide/svelte'
	import { onDestroy } from 'svelte'
	import type { CompletionFeedback } from './feedback'

	let { source, zh }: { source: CompletionFeedback; zh: boolean } = $props()
	let hover = $state(false)
	let focus = $state(false)
	let hidden = $state(document.hidden)
	$effect(() => {
		if (!$source || hover || focus || hidden) return
		const timer = setTimeout(() => source.clear(), 4500)
		return () => clearTimeout(timer)
	})
	function dismiss() {
		hover = focus = false
		source.clear()
	}
	onDestroy(() => source.clear())
</script>

<svelte:document onvisibilitychange={() => (hidden = document.hidden)} />
<div class="confirmation-layer" role="status" aria-atomic="true">
	{#if $source}
		<div class="ack">
			<CircleCheck size={17} aria-hidden="true" />
			<span>
				{#if $source.kind === 'finished'}
					{zh ? '任务已完成' : 'Task completed'}
				{:else}
					{zh ? '已完成本次，任务将继续重复' : 'Occurrence completed. Task repeats.'}
				{/if}
			</span>
			{#if $source.count > 1}<b class="digits">×{$source.count}</b>{/if}
			<button
				aria-label={zh ? '关闭完成提示' : 'Dismiss confirmation'}
				class="icon-key"
				onclick={dismiss}
				onfocus={() => (focus = true)}
				onblur={() => (focus = false)}
				onpointerenter={(event) => (hover = event.pointerType === 'mouse')}
				onpointerleave={() => (hover = false)}
			>
				<X size={16} aria-hidden="true" />
			</button>
		</div>
	{/if}
</div>

<style>
	.confirmation-layer {
		position: fixed;
		top: calc(3.4rem + env(safe-area-inset-top));
		left: 50%;
		transform: translateX(-50%);
		max-width: min(94vw, 25rem);
		width: max-content;
		z-index: 59;
		pointer-events: none;
	}
	.ack {
		display: flex;
		align-items: center;
		gap: 0.5rem;
		padding: 2px 3px 2px 0.7rem;
		line-height: 1.3;
		font-size: 0.875rem;
		font-weight: 650;
		background: var(--surface);
		color: var(--ink);
		border: 1px solid var(--ink);
		border-inline-start: 4px solid var(--blue);
		box-shadow: 3px 4px 0 rgb(0 0 0 / 0.12);
		overflow-wrap: anywhere;
	}
	.ack :global(svg),
	.ack b,
	.ack button {
		flex: none;
	}
	.ack b {
		background: var(--accent);
		color: #171819;
		padding-inline: 0.25rem;
	}
	.ack button {
		pointer-events: auto;
	}
	@media (max-width: 600px) {
		.confirmation-layer {
			top: auto;
			bottom: calc(4.5rem + env(safe-area-inset-bottom));
		}
	}
	@media (prefers-reduced-motion: no-preference) {
		.ack {
			animation: confirm-in 0.15s var(--ease);
		}
	}
	@keyframes confirm-in {
		from {
			opacity: 0;
			transform: translateY(-4px);
		}
	}
</style>
