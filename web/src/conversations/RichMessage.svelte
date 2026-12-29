<script lang="ts">
	import type { Navigation } from '../core/navigation.svelte'
	import { MarkdownTape } from './tape'
	let {
		text,
		nav,
		streaming = false,
		zh,
		onReadable,
		showSource,
	}: {
		text: string
		nav: Navigation
		streaming?: boolean
		zh: boolean
		onReadable?: () => () => void
		showSource: (event: MouseEvent) => void
	} = $props()
	let empty = $state(false)
	function markdown(node: HTMLElement) {
		const tape = new MarkdownTape(node)
		$effect(() => {
			tape.update(text, streaming)
			// Only finished text needs this check. Do not scan a growing
			// stream every frame or acknowledge a blank sanitized fragment.
			const missing = !streaming && !node.textContent?.trim() && !node.querySelector('hr')
			empty = missing
			if (!streaming && !missing) return onReadable?.()
		})
		const open = (event: MouseEvent) => {
			if (
				event.defaultPrevented ||
				event.button !== 0 ||
				event.ctrlKey ||
				event.metaKey ||
				event.shiftKey ||
				event.altKey
			)
				return
			const a = event.target instanceof Element ? event.target.closest('a') : null
			if (!a || a.origin !== location.origin || a.target === '_blank') return
			event.preventDefault()
			nav.go(a.href)
		}
		node.addEventListener('click', open)
		return () => node.removeEventListener('click', open)
	}
</script>

<div class="ar-content" {@attach markdown}></div>
{#if empty}
	<p>{zh ? '没有可预览的文字。' : 'There is no text to preview.'}</p>
	<button class="action frame" onclick={showSource}>{zh ? '查看原文' : 'Read as text'}</button>
{/if}
