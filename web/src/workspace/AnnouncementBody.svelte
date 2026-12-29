<script lang="ts">
	import { fragment } from '../editor/clean'
	import Document from '../editor/Document.svelte'

	let { html, summary }: { html: string; summary?: string } = $props()

	function firstLine(text: string) {
		const body = fragment(text)
		return (body.querySelector('p,h1,h2,h3,li,blockquote')?.textContent ?? body.textContent)
			?.trim()
			.split('\n')[0]
	}
</script>

{#if summary !== undefined}
	{firstLine(html) || summary}
{:else}
	<Document {html} />
{/if}
