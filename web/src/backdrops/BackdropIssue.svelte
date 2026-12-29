<script lang="ts">
	import { RefreshCw } from '@lucide/svelte'
	let {
		retry,
		busy = false,
		tray = false,
	}: { retry?: (trigger: HTMLButtonElement) => void; busy?: boolean; tray?: boolean } = $props()
</script>

<div class={['backdrop-issue', { tray }]}>
	<span role="status">
		{#if retry}
			<span class="en">Background could not load.</span><span class="zh">未能加载项目背景。</span>
		{:else}
			<span class="en">Background unavailable.</span><span class="zh">当前无法访问项目背景。</span>
		{/if}
	</span>
	{#if retry}
		<button
			class="ba-control"
			type="button"
			aria-disabled={busy}
			onclick={(event) => {
				if (!busy) retry?.(event.currentTarget)
			}}
		>
			<RefreshCw size={15} aria-hidden="true" />
			<span class="en">{busy ? 'Retrying background…' : 'Retry background'}</span>
			<span class="zh">{busy ? '正在重试背景…' : '重试背景'}</span>
		</button>
	{/if}
</div>

<style>
	.backdrop-issue {
		display: flex;
		align-items: center;
		justify-content: center;
		flex-wrap: wrap;
		column-gap: 10px;
		padding-inline: 8px;
		color: var(--ink);
		font-size: 0.8125rem;
		line-height: 1.4;
	}
	.tray {
		flex: none;
		justify-content: flex-start;
		background: var(--surface);
		border-top: 1px solid var(--line);
		padding-inline: 12px;
		min-block-size: 36px;
	}
	button {
		display: inline-flex;
		align-items: center;
		gap: 5px;
		min-block-size: 36px;
		padding-inline: 8px;
		font: inherit;
		font-weight: 650;
		color: var(--ink);
		background: var(--paper);
		border: 1px solid var(--line);
		cursor: pointer;
	}
	button:focus-visible {
		outline: 2px solid var(--blue);
		outline-offset: -2px;
	}
	button[aria-disabled='true'] {
		cursor: default;
	}
	.zh,
	:global(html:lang(zh)) .en {
		display: none;
	}
	:global(html:lang(zh)) .zh {
		display: inline;
	}
	@media (pointer: coarse) {
		button {
			min-block-size: 44px;
		}
	}
	@media print {
		.tray {
			display: none;
		}
	}
</style>
