<script lang="ts">
	import { localize } from '../i18n/messages.svelte'
	import type { Snippet } from 'svelte'
	import { X } from '@lucide/svelte'
	import type { Lang } from '../board/types'
	import './controls.css'
	let {
		title,
		kicker,
		lang,
		close,
		children,
		footer,
		locked = false,
		wide = false,
		bodyOnly = false,
		suspended = false,
	}: {
		title: string
		kicker: string
		lang: Lang
		close: () => void
		children: Snippet
		footer?: Snippet
		locked?: boolean
		wide?: boolean
		bodyOnly?: boolean
		suspended?: boolean
	} = $props()
	let node: HTMLDialogElement
	$effect(() => {
		if (suspended) return
		const dialog = node
		dialog.showModal()
		return () => dialog.close()
	})
</script>

<dialog
	class={['drive-ui', { wide, bodyOnly }]}
	bind:this={node}
	aria-label={title}
	oncancel={(e) => {
		e.preventDefault()
		if (!locked) close()
	}}
>
	{#if !bodyOnly}<header>
			<div>
				<span class="digits" title={kicker}>{kicker}</span>
				<h2>{title}</h2>
			</div>
			<button
				type="button"
				class="icon-key"
				disabled={locked}
				aria-label={localize('misc.close', lang === 'zh-CN' ? '关闭' : 'Close')}
				onclick={close}
			>
				<X size={20} />
			</button>
		</header>{/if}
	{#if !bodyOnly}<div data-network-slot></div>{/if}
	<div class="inner">{@render children()}</div>
	{#if footer}<footer>{@render footer()}</footer>{/if}
</dialog>

<style>
	dialog {
		margin: auto;
		min-width: 0;
		width: min(38rem, 100% - 24px);
		max-width: 100%;
		border: 1px solid var(--ink);
		border-top-width: 4px;
		background: var(--surface);
		color: var(--ink);
		max-height: calc(100dvh - 28px);
		padding: 0;
		box-shadow: 0 12px 64px #0003;
	}
	dialog[open] {
		display: flex;
		flex-direction: column;
		animation: open 0.18s var(--ease);
	}
	@keyframes open {
		from {
			transform: translateY(10px);
			opacity: 0.2;
		}
	}
	dialog::backdrop {
		background: rgb(8 14 25/0.5);
	}
	.wide {
		width: min(62rem, 100% - 24px);
	}
	.bodyOnly {
		height: min(50rem, 100dvh - 28px);
	}
	header,
	footer {
		flex-shrink: 0;
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 8px;
		border-block-end: 1px solid var(--line);
		padding: 12px clamp(12px, 3vw, 20px);
	}
	header > div {
		min-width: 0;
	}
	header > button {
		flex-shrink: 0;
	}
	header span {
		display: block;
		overflow: hidden;
		white-space: nowrap;
		text-overflow: ellipsis;
		color: var(--muted);
	}
	h2 {
		font-size: 1.2rem;
		margin: 2px 0 0;
		text-wrap: pretty;
		overflow-wrap: anywhere;
		line-height: 1.3;
	}
	[data-network-slot] {
		flex: none;
		min-width: 0;
		max-height: 28dvh;
		overflow: auto;
		overscroll-behavior: contain;
	}
	.inner {
		min-height: 0;
		min-width: 0;
		overflow: auto;
		overscroll-behavior: contain;
		padding: clamp(12px, 3vw, 20px);
		overflow-wrap: anywhere;
	}
	.bodyOnly .inner {
		display: flex;
		flex: 1;
		padding: 0;
		overflow: hidden;
	}
	footer {
		border: 0;
		border-top: 1px solid var(--line);
		background: var(--paper);
		flex-wrap: wrap;
		justify-content: flex-end;
		max-height: 37dvh;
		overflow: auto;
	}
	@media (max-height: 460px) {
		header,
		footer {
			padding: 6px 12px;
		}
		header span {
			display: none;
		}
	}
</style>
