<script lang="ts">
	import { loadMessage } from '../conversations/loadTranscript'
	import { openView } from '../core/viewLoader'
	import { localize } from '../i18n/messages.svelte'
	import type { Context } from './model'

	let { text, lang, nav }: { text: string } & Pick<Context, 'lang' | 'nav'> = $props()
	const zh = $derived(lang === 'zh-CN')
	// Either public module may fail independently. Start both together, and
	// let the user reload only the reader without re-running organization.
	function load(retry = false) {
		return Promise.all([openView('notes/Read', () => import('./Read.svelte'), retry), loadMessage(retry)])
	}
	let modules = $state.raw(load())
	let preview: HTMLElement
	function retry(event: MouseEvent) {
		if (event.detail === 0) preview.focus({ preventScroll: true })
		modules = load(true)
	}
</script>

<div
	role="group"
	aria-label={zh ? '预览正文' : 'Article preview'}
	tabindex="-1"
	bind:this={preview}
	class="reading"
>
	{#await modules}
		<div class="stage" role="status">{zh ? '正在排版…' : 'Formatting…'}</div>
	{:then parts}
		{const Reader = $derived(parts[0].default)}
		<Reader {lang} {nav} {text} renderer={parts[1]} />
	{:catch}
		<div class="stage">
			<p role="alert">
				{zh ? '预览暂时无法加载，原文仍保留。' : 'Could not load the preview. Your text is still here.'}
			</p>
			<button class="action frame" onclick={retry}>
				{localize('sharing.retry', zh ? '重试' : 'Retry')}
			</button>
		</div>
	{/await}
</div>

<style>
	.reading {
		display: flex;
		flex-direction: column;
		flex: 1 1 auto;
		min-height: 0;
		min-width: 0;
		overflow: auto;
	}
	.reading:focus-visible {
		outline-offset: -2px;
	}
</style>
