<script lang="ts">
	import { ChevronLeft, ChevronRight } from '@lucide/svelte'
	import type { MessageRenderer } from '../conversations/loadTranscript'
	import { sections, type Context } from './model'
	let {
		text,
		lang,
		nav,
		renderer,
	}: { text: string; renderer: MessageRenderer } & Pick<Context, 'lang' | 'nav'> = $props()
	let zh = $derived(lang === 'zh-CN')
	// Render one bounded block at a time for very long records. The untouched
	// Markdown source is used for editing, saving and export.
	let starts = $derived(sections(text))
	let index = $state(0),
		part = $derived(Math.min(index, starts.length - 1))
	let block = $derived(text.slice(starts[part], starts[part + 1]))
	let pane = $state<HTMLElement>()
	function step(n: number) {
		index = part + n
		if (pane) pane.scrollTop = 0
	}
</script>

{#if starts.length > 1}<div class="pager">
		<button
			class="icon-key"
			disabled={!part}
			aria-label={zh ? '上一段' : 'Previous section'}
			onclick={() => step(-1)}
		>
			<ChevronLeft size={17} />
		</button>
		<small>{zh ? '长文分段预览' : 'Long document'} · {part + 1} / {starts.length}</small>
		<button
			class="icon-key"
			disabled={part === starts.length - 1}
			aria-label={zh ? '下一段' : 'Next section'}
			onclick={() => step(1)}
		>
			<ChevronRight size={17} />
		</button>
	</div>{/if}
<div class="read" bind:this={pane} data-voice-scroll="article">
	{#if text}<renderer.default text={block} {nav} {zh} />{:else}<p>
			{zh ? '暂无正文。' : 'No article yet.'}
		</p>{/if}
</div>

<style>
	.pager {
		display: flex;
		align-items: center;
		gap: 6px;
		justify-content: center;
		background: var(--paper);
	}
	.read {
		flex: 1;
		overflow: auto;
		min-width: 0;
		padding: 16px clamp(14px, 2cqw, 35px);
		line-height: 1.75;
		font-size: 1rem;
		overflow-wrap: anywhere;
	}
	.read :global(.ar-content) {
		margin-inline: auto;
		max-width: 76ch;
	}
	.read :global(.ar-content > :first-child) {
		margin-top: 0;
	}
	.read :global(:is(h1, h2, h3, h4)) {
		line-height: 1.35;
		letter-spacing: -0.02em;
	}
	.read :global(h1) {
		font-size: 1.5rem;
	}
	.read :global(h2) {
		font-size: 1.25rem;
	}
	.read :global(pre) {
		max-width: 100%;
		overflow: auto;
		background: var(--paper);
		padding: 12px;
	}
	.read :global(blockquote) {
		margin-inline: 0;
		padding-left: 14px;
		border-left: 3px solid var(--blue);
		color: var(--muted);
	}
	.read :global(table) {
		display: block;
		max-width: 100%;
		overflow: auto;
		border-collapse: collapse;
	}
	.read :global(:is(td, th)) {
		padding: 5px 10px;
		border: 1px solid var(--line);
	}
	.read :global(a) {
		color: var(--blue);
	}
</style>
