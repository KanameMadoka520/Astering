<script lang="ts">
	import { localize } from '../i18n/messages.svelte'
	import { onMount } from 'svelte'
	import { X, Maximize2 } from '@lucide/svelte'
	import type { Lang } from '../board/types'
	import type { Session } from '../core/session'
	import type { Navigation } from '../core/navigation.svelte'
	import Inbox from './Inbox.svelte'
	let { session, lang, nav, close }: { session: Session; lang: Lang; nav: Navigation; close: () => void } =
		$props()
	let title = $derived(lang === 'zh-CN' ? '通知' : 'Notifications')
	let expand = $derived(lang === 'zh-CN' ? '打开通知中心' : 'Open notification center')
	let node: HTMLDialogElement
	onMount(() => {
		node.showModal()
		return () => node.close()
	})
	function dismiss() {
		node.close()
		close()
	}
</script>

<dialog
	class="tray"
	aria-label={title}
	bind:this={node}
	oncancel={(e) => {
		e.preventDefault()
		dismiss()
	}}
	onpointerdown={(e) => {
		if (e.target === node) dismiss()
	}}
>
	<div class="surface">
		<header>
			<h2>{title}</h2>
			<button
				class="icon-key"
				title={expand}
				aria-label={expand}
				onclick={() => {
					nav.go('/notifications')
					if (nav.current.name === 'notifications') dismiss()
				}}
			>
				<Maximize2 size={17} />
			</button>
			<button
				class="icon-key"
				title={localize('misc.close', lang === 'zh-CN' ? '关闭' : 'Close')}
				aria-label={localize('misc.close', lang === 'zh-CN' ? '关闭' : 'Close')}
				onclick={dismiss}
			>
				<X size={19} />
			</button>
		</header>
		<Inbox {session} {lang} {nav} close={dismiss} />
	</div>
</dialog>

<style>
	.tray {
		margin: 0;
		padding: 0;
		inset: max(6px, env(safe-area-inset-top)) 6px auto auto;
		max-height: calc(100dvh - 12px - env(safe-area-inset-top));
		max-width: 100%;
		width: min(30rem, 100% - 12px);
		overflow: visible;
		background: transparent;
		color: var(--ink);
		border: 0;
	}
	.tray::backdrop {
		background: #070c1866;
	}
	.surface {
		display: flex;
		flex-direction: column;
		max-height: inherit;
		background: var(--surface);
		border: 1px solid var(--ink);
		border-top-width: 4px;
		box-shadow: 0 10px 40px #0004;
	}
	.tray[open] .surface {
		animation: appear 0.16s var(--ease);
	}
	@keyframes appear {
		from {
			opacity: 0.3;
			transform: translateX(10px);
		}
	}
	header {
		padding: 5px 8px 5px 16px;
		display: flex;
		align-items: center;
		gap: 4px;
		border-bottom: 1px solid var(--line);
		flex: none;
	}
	h2 {
		font-size: 1.07rem;
		flex: 1;
	}
	@media (max-width: 500px) {
		.tray {
			inset: 0;
			width: 100%;
			max-height: 100dvh;
		}
		.surface {
			height: 100dvh;
			border-inline: 0;
			padding: max(0px, env(safe-area-inset-top)) 0 env(safe-area-inset-bottom);
		}
	}
</style>
