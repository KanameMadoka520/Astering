<script module lang="ts">
	import { tick, untrack } from 'svelte'
	import { openView } from '../core/viewLoader'
	import { simpleParagraph } from './paragraph'

	// Cache code only. Content, links and navigation stay on the owning turn.
	type Format = (typeof import('./RichMessage.svelte'))['default']
	let Formatted = $state.raw<Format>()
	let failed = $state(false)
	let pending = $state(false)

	export async function prepareFormatting(retry = false) {
		if (Formatted || pending || (failed && !retry)) return
		pending = true
		failed = false
		try {
			Formatted = (await openView('conversations/RichMessage', () => import('./RichMessage.svelte'), retry))
				.default
		} catch {
			failed = true
		} finally {
			pending = false
		}
	}
</script>

<script lang="ts">
	import type { Navigation } from '../core/navigation.svelte'
	let {
		text,
		nav,
		zh,
		streaming = false,
		onReadable,
	}: {
		text: string
		nav: Navigation
		zh: boolean
		streaming?: boolean
		onReadable?: () => () => void
	} = $props()
	let source = $state(false)
	let unavailable = $state(false)
	let original = $state<HTMLDivElement>()
	async function showSource(event: MouseEvent) {
		source = true
		unavailable = false
		if (event.detail === 0) {
			await tick()
			original?.focus({ preventScroll: true })
		}
	}
	async function restoreFormatting(event: MouseEvent) {
		const trigger = event.currentTarget as HTMLButtonElement
		unavailable = false
		if (!Formatted) await prepareFormatting(true)
		// An indirect dependency can remain unavailable. Never discard the
		// reader's plain text to show the same error panel again.
		if (!Formatted) {
			unavailable = true
			return
		}
		if (
			event.detail === 0 &&
			(document.activeElement === trigger || document.activeElement === document.body)
		)
			trigger.closest<HTMLElement>('.ar-viewport, .reading')?.focus({ preventScroll: true })
		source = false
	}
	function readable() {
		if (!streaming && text.trim()) return onReadable?.()
	}
	// Keep the incremental renderer while tokens are still arriving. A plain
	// reply can already be read while the first stream loads the formatter.
	let streamed = $state(untrack(() => streaming))
	let plain = $derived((!streamed || !Formatted) && simpleParagraph(text))
	$effect.pre(() => {
		if (streaming) streamed = true
		if (streaming || !plain) untrack(() => void prepareFormatting())
	})
</script>

{#if source}
	<div class="ar-content" {@attach readable}>
		<div class="source" tabindex="-1" bind:this={original}>{text}</div>
		{#if unavailable && !Formatted}
			<p role="status">
				{zh ? '仍无法排版，已保留原文。' : 'Formatting is still unavailable. You can keep reading the text.'}
			</p>
		{/if}
		<button class="action frame" disabled={pending} onclick={restoreFormatting}>
			{#if pending}{zh ? '正在排版…' : 'Formatting…'}
			{:else if Formatted}{zh ? '返回排版视图' : 'Back to formatted view'}
			{:else}{zh ? '重试排版' : 'Retry formatting'}{/if}
		</button>
	</div>
{:else if plain}
	<div class="ar-content" {@attach readable}><p>{text}</p></div>
{:else if Formatted}
	<Formatted {text} {nav} {streaming} {onReadable} {zh} {showSource} />
{:else if failed}
	<div class="ar-warning unformatted">
		<span role="status">
			{zh
				? '暂时无法排版。可以先读原文，重试不会重新发送。'
				: 'Formatting is unavailable. You can read the original text. Retrying won’t resend it.'}
		</span>
		<button class="action frame" onclick={showSource}>
			{zh ? '查看原文' : 'Read as text'}
		</button>
		<button class="action" onclick={() => void prepareFormatting(true)}>
			{zh ? '重新加载内容' : 'Retry loading message'}
		</button>
	</div>
{:else}
	<p role="status">{zh ? '正在排版…' : 'Formatting message…'}</p>
{/if}

<style>
	.unformatted {
		display: flex;
		flex-wrap: wrap;
		gap: 8px;
		overflow-wrap: anywhere;
	}
	.unformatted span {
		flex: 1 0 100%;
	}
	.source {
		white-space: pre-wrap;
		overflow-wrap: anywhere;
	}
	.source:focus-visible {
		outline-offset: 2px;
	}
</style>
