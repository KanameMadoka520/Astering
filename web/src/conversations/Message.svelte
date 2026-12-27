<script lang="ts">
	import type { Navigation } from '../core/navigation.svelte'
	import { MarkdownTape } from './tape'
	let { text, nav, streaming = false }: { text: string; nav: Navigation; streaming?: boolean } = $props()
	function markdown(node: HTMLElement) {
		const tape = new MarkdownTape(node)
		$effect(() => tape.update(text, streaming))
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
