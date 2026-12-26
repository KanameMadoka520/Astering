<script lang="ts">
	import { fragment } from './clean'
	let { html }: { html: string } = $props()
	function attach(node: HTMLElement) {
		node.replaceChildren(fragment(html))
	}
</script>

<div class="prose" {@attach attach}></div>

<style>
	.prose {
		font-size: 0.98rem;
		line-height: 1.75;
		overflow: auto;
		overflow-wrap: anywhere;
		min-width: 0;
	}
	.prose :global(a) {
		color: var(--blue);
		text-decoration: underline;
	}
	.prose :global(blockquote) {
		margin-inline: 0;
		padding: 0 12px;
		border-left: 3px solid var(--ink);
	}
	.prose :global(table) {
		border-collapse: collapse;
		min-width: 80%;
	}
	.prose :global(td),
	.prose :global(th) {
		border: 1px solid var(--line);
		padding: 4px 8px;
	}
	.prose :global(pre) {
		white-space: pre-wrap;
		background: var(--dim);
		padding: 12px;
	}
</style>
