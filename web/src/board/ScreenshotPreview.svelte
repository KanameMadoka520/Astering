<script lang="ts">
	import { onMount } from 'svelte'
	import { Eye, ShieldCheck } from '@lucide/svelte'
	import { openView } from '../core/viewLoader'
	import type { Lang } from './types'

	// Do not accept a session, board, task, theme image or user-defined label.
	// Even the number of columns and rows belongs to this fictional project.
	let {
		lang,
		kind,
		dismiss,
	}: {
		lang: Lang
		kind: 'kanban' | 'list' | 'table' | 'gantt'
		dismiss: () => void
	} = $props()
	let dialog: HTMLDialogElement
	let zh = $derived(lang === 'zh-CN')
	let title = $derived(zh ? '隐私截图预览' : 'Private screenshot preview')

	// Keep the full-screen cover, escape route and focus in the synchronous
	// component. The illustration may fail to load or arrive after dismissal.
	function load() {
		// Both entry points are user gestures. On a private LAN WebKit can
		// report offline and retain a failed import across document loads.
		return openView('board/ScreenshotExample', () => import('./ScreenshotExample.svelte'), true)
	}
	let example = $state.raw(load())
	let restore: HTMLButtonElement
	function retry() {
		restore.focus({ preventScroll: true })
		example = load()
	}

	onMount(() => {
		dialog.showModal()
		return () => dialog.close()
	})
</script>

<dialog
	bind:this={dialog}
	aria-label={title}
	oncancel={(event) => {
		event.preventDefault()
		dismiss()
	}}
	onkeydown={(event) => event.stopPropagation()}
>
	<header>
		<p><ShieldCheck size={18} />{title}</p>
		<span>{zh ? '仅展示示例数据' : 'Sample data only'}</span>
		<button bind:this={restore} class="ba-control ba-solid" onclick={dismiss}>
			<Eye size={16} />{zh ? '恢复真实内容' : 'Restore real content'}
		</button>
	</header>

	{#await example}
		<p class="placeholder" role="status">
			{zh ? '真实内容已隐藏，正在加载示例…' : 'Real content is hidden. Loading sample…'}
		</p>
	{:then module}
		<module.default {lang} {kind} />
	{:catch}
		<div class="placeholder">
			<p role="alert">
				{zh
					? '示例暂时无法加载，真实内容仍已隐藏。'
					: 'The sample could not load. Real content is still hidden.'}
			</p>
			<button class="ba-control" onclick={retry}>{zh ? '重新加载示例' : 'Retry sample'}</button>
		</div>
	{/await}
</dialog>

<style>
	dialog {
		position: fixed;
		inset: 0;
		margin: 0;
		padding: 0;
		width: 100%;
		height: 100dvh;
		max-width: none;
		max-height: none;
		border: 0;
		color: var(--ink);
		background: var(--paper);
		opacity: 1;
		animation: none;
		transition: none;
		overflow: auto;
		overscroll-behavior: contain;
		--edge: max(var(--ba-edge), env(safe-area-inset-left), env(safe-area-inset-right));
	}
	dialog[open] {
		display: flex;
		flex-direction: column;
	}
	/* Measure the inner rows. Chromium can keep an open top-layer dialog's
	   original font metrics when the user changes the text size. */
	dialog::backdrop {
		background: var(--paper);
	}
	header,
	header p {
		display: flex;
		align-items: center;
		gap: 0.45rem;
	}
	header {
		container: preview / inline-size;
		padding: 0.32rem var(--edge);
		background: var(--surface);
		border-bottom: 1px solid var(--line);
		flex: none;
		position: sticky;
		top: 0;
		z-index: 3;
		gap: 0.9rem;
		padding-top: calc(0.25rem + env(safe-area-inset-top));
	}
	header p {
		margin: 0;
		font-size: 0.95rem;
		font-weight: 720;
		line-height: 1.2;
	}
	header :global(svg) {
		flex: none;
	}
	header span {
		font-size: 0.875rem;
		color: var(--muted);
		border-inline-start: 1px solid var(--line);
		padding-inline-start: 0.85rem;
	}
	header button {
		margin-inline-start: auto;
		min-height: 44px;
	}
	.placeholder {
		margin: auto;
		padding: 1rem var(--edge);
		max-width: 36rem;
		overflow-wrap: anywhere;
		text-align: center;
	}
	@media (max-width: 44rem) {
		header {
			gap: 0.4rem;
		}
		header span {
			display: none;
		}
	}
	@media (max-width: 26rem) {
		header p {
			font-size: 0.8rem;
		}
		header button {
			min-width: 0;
			max-width: 58%;
			white-space: normal;
			line-height: 1.15;
			padding-inline: 0.55rem;
		}
	}
	@media (max-width: 21rem) {
		header p :global(svg) {
			display: none;
		}
	}
	@media (max-height: 27rem) {
		header {
			position: relative;
		}
	}
	@container preview (max-width: 17em) {
		header button :global(svg) {
			display: none;
		}
	}
</style>
