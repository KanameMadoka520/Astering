<script lang="ts">
	import type { Cooldown } from '../core/cooldown.svelte'
	let { clock, zh }: { clock: Cooldown; zh: boolean } = $props()
</script>

{#if clock.visible}
	<p class="issue">
		<span role="alert">
			{zh ? '操作频繁，请稍后手动重试。' : 'Too many requests. Please retry manually.'}
		</span>
		{#if clock.seconds}
			<span role="timer" aria-live="off">
				{zh ? '还需等待 ' + clock.seconds + ' 秒' : 'Wait ' + clock.seconds + ' s'}
			</span>
		{/if}
	</p>
{/if}

<style>
	p {
		font-size: 0.9rem;
		line-height: 1.45;
		overflow-wrap: anywhere;
	}
	[role='timer'] {
		font: 600 0.95rem var(--mono);
		display: block;
		font-variant-numeric: tabular-nums;
	}
</style>
