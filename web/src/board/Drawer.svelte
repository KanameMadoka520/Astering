<script lang="ts">
	import { onMount, type Snippet } from 'svelte'
	import { ArrowDownToLine, X } from '@lucide/svelte'
	import NavigationIsland from '../shell/NavigationIsland.svelte'
	import { useIsland } from '../shell/island.svelte'

	const island = useIsland()

	let {
		title,
		closeLabel,
		dismiss,
		dismissButton,
		closing = false,
		children,
		detail = false,
		endJump,
	}: {
		title: string
		closeLabel: string
		dismiss: () => void
		dismissButton?: () => void
		closing?: boolean
		children: Snippet
		detail?: boolean
		endJump?: { label: string; destination: string }
	} = $props()
	let dialog: HTMLDialogElement
	let content = $state<HTMLDivElement>()
	let end = $state<HTMLDivElement>()
	let jumpVisible = $state(false)
	let pressedOutside = false
	let shown = $state(false)
	onMount(() => {
		dialog.showModal()
		// Native focus belongs to the close button. Mount the long task
		// after showModal's forced layout, still before first paint.
		shown = true
		return () => dialog.close()
	})
	$effect(() => {
		const viewport = content
		const marker = end
		if (!viewport || !marker || typeof IntersectionObserver !== 'function') return
		const desktop = matchMedia('(min-width: 769px)')
		let observer: IntersectionObserver | undefined
		const watch = () => {
			observer?.disconnect()
			jumpVisible = false
			if (!desktop.matches) return
			observer = new IntersectionObserver(
				(entries) => {
					const last = entries.at(-1)
					if (last && end === marker) jumpVisible = desktop.matches && !last.isIntersecting
				},
				{ root: viewport },
			)
			observer.observe(marker)
		}
		watch()
		desktop.addEventListener('change', watch)
		return () => {
			desktop.removeEventListener('change', watch)
			observer?.disconnect()
			jumpVisible = false
		}
	})
	function reachEnd() {
		if (!content || !end) return
		content.scrollTop = content.scrollHeight
		end.focus({ preventScroll: true })
	}
</script>

<dialog
	bind:this={dialog}
	class={{ detail }}
	aria-label={title}
	oncancel={(event) => {
		event.preventDefault()
		dismiss()
	}}
	onpointerdown={(event) => {
		pressedOutside = event.target === dialog
	}}
	onpointerup={(event) => {
		if (pressedOutside && event.target === dialog) dismiss()
		pressedOutside = false
	}}
>
	<div class="inside">
		<header>
			<h2>{title}</h2>
			{#if detail && shown && island}
				<div {@attach island.mount}><NavigationIsland {island} compact /></div>
			{/if}
			{#if endJump && jumpVisible}
				<button class="ba-control jump-end" aria-label={endJump.label} title={endJump.label} onclick={reachEnd}>
					<ArrowDownToLine size={17} />
				</button>
			{/if}
			<button
				class="ba-control"
				data-detail-close={detail ? '' : undefined}
				aria-label={closeLabel}
				aria-busy={closing || undefined}
				aria-disabled={closing || undefined}
				onclick={() => {
					if (!closing) (dismissButton ?? dismiss)()
				}}
			><X size={20} /></button>
		</header>
		<div class="content" bind:this={content}>
			{#if shown || !detail}{@render children()}{/if}
			{#if endJump}
				<div class="content-end" bind:this={end} role="group" aria-label={endJump.destination} tabindex="-1"></div>
			{/if}
		</div>
	</div>
</dialog>

<style>
	dialog {
		position: fixed;
		color: var(--ink);
		background: var(--surface);
		border: 1px solid var(--line);
		padding: 0;
		top: calc(3rem + env(safe-area-inset-top, 0px));
		right: 1.25rem;
		bottom: auto;
		left: auto;
		width: min(390px, 96vw);
		max-width: 100vw;
		max-height: 100dvh;
		box-shadow: 0 15px 44px #0e202e26;
		margin: 0;
	}
	dialog::backdrop {
		background: rgb(12 17 20 / 0.24);
	}
	.inside {
		display: flex;
		flex-direction: column;
		max-height: calc(100dvh - 5rem - env(safe-area-inset-top, 0px));
	}
	header {
		display: flex;
		align-items: center;
		min-height: 48px;
		padding: 0 0.45rem 0 1.125rem;
		border-top: 3px solid currentColor;
		border-bottom: 1px solid var(--line);
	}
	header::before {
		content: '';
		position: absolute;
		top: 0;
		left: 0;
		width: 48px;
		height: 3px;
		background: repeating-linear-gradient(-55deg, #1b2024 0 2px, var(--accent) 2px 6px);
	}
	h2 {
		flex: 1;
		font-size: 1.08rem;
		margin: 0;
		overflow-wrap: anywhere;
	}
	.content {
		overflow-y: auto;
		padding: 1rem 1.125rem max(1.25rem, env(safe-area-inset-bottom, 0px));
		overscroll-behavior: contain;
		overflow-wrap: anywhere;
	}
	dialog.detail {
		top: env(safe-area-inset-top, 0px);
		right: 0;
		width: clamp(440px, 37vw, 680px);
	}
	.detail .inside {
		height: calc(100dvh - env(safe-area-inset-top, 0px));
		max-height: none;
	}
	.detail .content {
		flex: 1 1 0;
		min-block-size: 0;
		padding-inline: clamp(1.125rem, 3vw, 2rem);
	}
	.jump-end {
		margin-inline-end: 0.35rem;
	}
	.content-end {
		block-size: 1px;
	}
	@media (max-width: 768px) {
		.jump-end {
			display: none;
		}
	}
	@media (max-width: 600px), (max-height: 480px) {
		dialog {
			width: 100%;
			inset: auto 0 0;
		}
		.inside {
			max-height: calc(100dvh - env(safe-area-inset-top, 0px));
		}
		dialog.detail {
			width: 100%;
		}
	}
	@media (prefers-reduced-motion: no-preference) {
		dialog[open] {
			animation: enter 0.16s cubic-bezier(0.16, 0.88, 0.26, 1);
		}
		@keyframes enter {
			from {
				opacity: 0.56;
				transform: translateX(14px);
			}
			to {
				opacity: 1;
				transform: none;
			}
		}
	}

	/* An opaque phone drawer covers the whole screen. Animate only the
	   accent strip so the body and controls can paint at full opacity. */
	@media (max-width: 600px) {
		.detail header {
			flex: none;
			padding-inline: clamp(10px, 4vw, 18px) 6px;
		}
		.detail .content {
			padding: 6px clamp(10px, 4vw, 18px) max(16px, env(safe-area-inset-bottom, 0px));
		}
		dialog.detail::backdrop {
			background: var(--surface);
		}
		dialog.detail[open] {
			animation: none;
		}
	}
	@media (max-width: 600px) and (prefers-reduced-motion: no-preference) {
		dialog.detail[open] header::before {
			animation: enter 0.16s cubic-bezier(0.16, 0.88, 0.26, 1);
		}
	}
</style>
