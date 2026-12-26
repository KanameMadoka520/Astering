<script lang="ts">
	import type { Navigation } from '../core/navigation.svelte'
	import { render } from './markdown'
	let { text, nav }: { text: string; nav: Navigation } = $props()
	function markdown(node: HTMLElement, value: string) {
		const write = (source: string) => {
			try {
				node.replaceChildren(render(source))
			} catch {
				node.textContent = source
			}
		}
		write(value)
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

<div class="ar-content" {@attach (node) => markdown(node, text)}></div>
