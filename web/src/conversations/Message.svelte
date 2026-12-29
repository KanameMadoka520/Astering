<script module lang="ts">
	import { untrack } from 'svelte'
	import { openView } from '../core/viewLoader'
	import { simpleParagraph } from './paragraph'

	// Cache code only. Content, links and navigation stay on the owning turn.
	type Format = (typeof import('./RichMessage.svelte'))['default']
	let Formatted = $state.raw<Format>()
	let failed = $state(false)
	let pending = false

	export function canRead(text?: string) {
		return !text || !!Formatted || simpleParagraph(text)
	}
	// Only on intent to read a conversation. These imports contain no
	// account data. Never speculate for a metered data-saving session.
	export function anticipateFormatting() {
		const link = (navigator as Navigator & { connection?: { saveData?: boolean; effectiveType?: string } })
			.connection
		if (link?.saveData || ['slow-2g', '2g'].includes(link?.effectiveType ?? '')) return false
		untrack(() => void prepareFormatting())
		return true
	}
	async function prepareFormatting(retry = false) {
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
	}: { text: string; nav: Navigation; zh: boolean; streaming?: boolean } = $props()
	// Keep the incremental renderer while tokens are still arriving. A plain
	// reply can already be read while the first stream loads the formatter.
	let streamed = $state(untrack(() => streaming))
	let plain = $derived((!streamed || !Formatted) && simpleParagraph(text))
	$effect.pre(() => {
		if (streaming) streamed = true
		if (streaming || !plain) untrack(() => void prepareFormatting())
	})
</script>

{#if plain}
	<div class="ar-content"><p>{text}</p></div>
{:else if Formatted}
	<Formatted {text} {nav} {streaming} />
{:else if failed}
	<div class="ar-warning">
		{zh
			? '暂时无法显示这段内容，重试不会再次发送消息。'
			: 'Cannot display this message yet. Retrying will not resend it.'}
		<button class="action" onclick={() => void prepareFormatting(true)}>
			{zh ? '重新加载内容' : 'Retry loading message'}
		</button>
	</div>
{:else}
	<p role="status">{zh ? '正在排版…' : 'Formatting message…'}</p>
{/if}
