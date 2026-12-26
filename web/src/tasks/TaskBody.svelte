<script lang="ts">
	import type { Session } from '../core/session'
	import type { Card } from '../board/hierarchy'
	import type { Lang } from '../board/types'
	import { mountBody } from './media'
	let { html, task, lang, session }: { html: string; task: Card; lang: Lang; session: Session } = $props()
	function content(node: HTMLElement) {
		return mountBody(node, html, session, task, lang)
	}
</script>

<div class="task-body" {@attach content}></div>

<style>
	.task-body {
		font-size: 0.98rem;
		line-height: 1.75;
		overflow: auto;
		overflow-wrap: anywhere;
		min-width: 0;
	}
	.task-body :global(a) {
		color: var(--blue);
		text-decoration: underline;
	}
	.task-body :global(blockquote) {
		margin-inline: 0;
		padding: 0 12px;
		border-left: 3px solid var(--ink);
	}
	.task-body :global(table) {
		border-collapse: collapse;
		min-width: 80%;
	}
	.task-body :global(td),
	.task-body :global(th) {
		border: 1px solid var(--line);
		padding: 4px 8px;
	}
	.task-body :global(pre) {
		white-space: pre-wrap;
		background: var(--dim);
		padding: 12px;
	}
</style>
