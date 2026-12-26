<script lang="ts">
	import { Images, ArrowUpRight } from '@lucide/svelte'
	import type { Navigation } from '../core/navigation.svelte'
	import type { RunResult } from '@sdk/types.gen'
	import { evidence } from './evidence'
	let { nav, run, zh }: { nav: Navigation; run: RunResult; zh: boolean } = $props()
	let current = $derived(evidence(run))
	function open(e: MouseEvent & { currentTarget: HTMLAnchorElement }) {
		if (e.ctrlKey || e.metaKey || e.altKey || e.shiftKey || e.button !== 0) return
		e.preventDefault()
		nav.go(e.currentTarget.href)
	}
</script>

{#each current.questions as item}
	<div class="ar-clarified">
		<span>{item.question}</span><strong>{zh ? '你的答复' : 'Your answer'}</strong>
		{item.answer}
	</div>
{/each}
{#each current.images as item}
	<div class="ar-clarified">
		<a href={'/tasks/' + item.task} onclick={open}>
			<Images size={16} />{item.label}<ArrowUpRight size={14} />
		</a>
		{#if item.tool === 'remove_task_description_image'}
			{zh
				? '图片已从正文移除，附件和网盘原件仍保留。'
				: 'Removed from the description. The attachment and Drive file remain.'}
		{:else if item.tool === 'insert_chat_image'}
			{zh
				? '图片已附加到任务。删除这段对话不会移除任务图片。'
				: 'Attached to the task. Deleting the chat keeps the task image.'}
		{:else}
			{zh
				? '正文图片已更新，原有附件仍保留。'
				: 'Description image updated. The previous attachments remain.'}
		{/if}
	</div>
{/each}

<style>
	.ar-clarified {
		margin-block: 8px;
		padding: 8px 11px;
		background: var(--paper);
		font-size: 0.875rem;
		line-height: 1.55;
		border-left: 3px solid var(--blue);
		overflow-wrap: anywhere;
		white-space: pre-wrap;
	}
	span,
	a {
		display: block;
		margin-bottom: 4px;
	}
	a {
		display: flex;
		align-items: center;
		gap: 6px;
		color: var(--blue);
	}
	a :global(svg) {
		flex: none;
	}
</style>
