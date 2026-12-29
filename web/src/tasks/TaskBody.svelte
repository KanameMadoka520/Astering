<script lang="ts">
	import type { Session } from '../core/session'
	import type { Card } from '../board/hierarchy'
	import type { Lang } from '../board/types'
	import { bodyReader, mountBody, usesTaskMarkup, type PreparedBody } from './media'
	let {
		html,
		task,
		lang,
		session,
		prepared,
		change,
		original,
	}: {
		html: string
		task: Card
		lang: Lang
		session: Session
		prepared?: PreparedBody
		change?: (index: number, checked: boolean) => void
		original?: (id: number) => void
	} = $props()
	// Switching editing mode can replace the parent's callbacks. Keep the
	// same pictures, focus and selection when the rendered content is unchanged.
	const check = (index: number, value: boolean) => change?.(index, value)
	const reveal = (id: number) => original?.(id)
	let onOriginal = $derived(/data-comment-id/i.test(html) && original ? reveal : undefined)
	let id = $derived(task.id)
	const prepare = bodyReader()
	let body = $derived(usesTaskMarkup(html) ? (prepared ?? prepare(html, task)) : undefined)
	function content(node: HTMLElement) {
		const mounted = mountBody(node, html, session, id, lang, body, check, onOriginal)
		// Editing becomes available after permission checks. Update only the
		// controls, not the pictures and the user's current text selection.
		if (mounted?.boxes.length) {
			$effect(() => {
				const disabled = !change
				for (const box of mounted.boxes) box.disabled = disabled
			})
		}
		return mounted?.release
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

	.task-body :global(ul[data-type='taskList']) {
		list-style: none;
		padding-inline-start: 0;
		margin: 0.4em 0;
	}
	.task-body :global(li[data-type='taskItem']) {
		position: relative;
		padding-inline-start: 2.1rem;
		min-height: 2.1rem;
	}
	.task-body :global(li[data-type='taskItem'] > p) {
		margin: 0;
	}
	.task-body :global(li[data-type='taskItem'] > input) {
		appearance: auto;
		position: absolute;
		inset-inline-start: 0;
		top: 0.18em;
		width: 1.32rem;
		height: 1.32rem;
		margin: 0;
		accent-color: var(--blue);
	}
	.task-body :global(li[data-type='taskItem'] > input:enabled) {
		cursor: pointer;
	}
	.task-body :global(li[data-checked='true'] > p) {
		color: var(--muted);
		text-decoration: line-through;
	}
	@media (pointer: coarse) {
		.task-body :global(li[data-type='taskItem']) {
			min-height: 44px;
		}
	}
	.task-body :global([data-member]) {
		font-weight: 600;
		color: var(--blue);
	}
</style>
