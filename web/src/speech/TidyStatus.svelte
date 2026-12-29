<script lang="ts">
	import { localize } from '../i18n/messages.svelte'
	import type { Tidier } from './tidy.svelte'
	let { tidy, zh }: { tidy: Tidier; zh: boolean } = $props()
</script>

{#if tidy.pending || tidy.proposal || tidy.failed || tidy.applied}
	<section class="tidy-status" data-tidy-status>
		<div role="status">
			{#if tidy.pending}
				{zh ? '正在整理，可以继续编辑或直接发送。' : 'Tidying up. You can still edit or send.'}
			{:else if tidy.proposal}
				{zh
					? '已保留你的新编辑，可展开复制整理结果。'
					: 'Your edits are safe. Expand to copy the suggestion.'}
			{:else if tidy.failed}
				{zh ? '整理未完成，已保留原文。' : 'Could not finish. Original text kept.'}
			{:else}
				{zh ? '已整理' : 'Tidied'} · {(tidy.elapsed / 1000).toFixed(2)} s
			{/if}
		</div>
		{#if tidy.canUndo}
			<button class="action" data-tidy-undo onclick={() => tidy.undo()}>{zh ? '恢复原文' : 'Undo'}</button>
		{/if}
		<button class="action" onclick={() => tidy.reset()}>
			{tidy.pending ? (localize('misc.cancel', zh ? '取消' : 'Cancel')) : zh ? '收起' : 'Dismiss'}
		</button>
		{#if tidy.proposal}
			<details>
				<summary>{zh ? '查看建议' : 'View suggestion'}</summary>
				<textarea
					readonly
					aria-label={zh ? '整理建议' : 'Suggested text'}
					rows="3"
					value={tidy.proposal}
					onfocus={(e) => e.currentTarget.select()}></textarea>
			</details>
		{/if}
	</section>
{/if}

<style>
	.tidy-status {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 4px;
		padding-block: 2px;
		font-size: 0.81rem;
		line-height: 1.45;
	}
	.tidy-status div {
		flex: 1;
		min-width: 8rem;
	}
	.tidy-status details,
	.tidy-status textarea {
		width: 100%;
		min-width: 0;
	}
	summary {
		cursor: pointer;
		padding: 7px 0;
	}
</style>
