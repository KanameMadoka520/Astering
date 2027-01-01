<script lang="ts">
	import { onDestroy } from 'svelte'
	import { localize } from '../i18n/messages.svelte'
	import { ArrowLeft, ArrowRight, CornerUpLeft } from '@lucide/svelte'
	import type { Navigation } from '../core/navigation.svelte'
	import { parentLocation, type Direction, type VoiceTrail } from '../speech/trail'

	let {
		nav,
		zh,
		trail,
		account,
		enabled,
		beforeMove,
		arrived,
	}: {
		nav: Navigation
		zh: boolean
		trail: VoiceTrail
		account: AbortSignal
		enabled: boolean
		beforeMove: () => void
		arrived: () => void
	} = $props()
	let previousIndex: number | undefined
	let choices = $state({ back: false, forward: false, parent: false })
	const section = $derived(
		['tab', 'scope', 'view', 'type', 'project'].map((key) => nav.url.searchParams.get(key)).join('|'),
	)

	onDestroy(() => trail.clear())

	$effect(() => {
		const url = nav.url
		if (!enabled || account.aborted) {
			trail.clear()
			previousIndex = undefined
			choices = { back: false, forward: false, parent: false }
			return
		}
		const index = nav.historyIndex
		trail.visit(url, account, index === previousIndex)
		previousIndex = index
		const available = (direction: Direction) => Boolean(trail.destination(url, account, direction))
		choices = {
			back: available('back'),
			forward: available('forward'),
			parent: Boolean(parentLocation(url, location.origin)),
		}
	})
	function go(direction: Direction) {
		if (!enabled || account.aborted) return
		beforeMove()
		const result = trail.move(
			nav.url,
			account,
			direction,
			(path) => {
				const from = nav.url
				nav.go(path)
				return nav.url !== from
			},
			true,
		)
		if (result === 'moved') arrived()
	}
</script>

{#if enabled && (choices.back || choices.forward || choices.parent)}
	<nav
		data-navigation-island
		aria-label={localize('navigation.history.title', zh ? '站内导航' : 'Site navigation')}
	>
		<div class="capsule">
			{#key nav.url.pathname + '|' + section}
				<span class="edge" aria-hidden="true"></span>
			{/key}
			{#if choices.back || choices.parent}
				<button type="button" onclick={() => go('back')}>
					{#if choices.back}
						<ArrowLeft size={17} aria-hidden="true" />{localize(
							'navigation.history.back',
							zh ? '返回' : 'Back',
						)}
					{:else}
						<CornerUpLeft size={17} aria-hidden="true" />{localize(
							'navigation.history.up',
							zh ? '上一级' : 'Up one level',
						)}
					{/if}
				</button>
			{/if}
			{#if choices.forward}
				<button type="button" onclick={() => go('forward')}>
					{localize('navigation.history.forward', zh ? '前进' : 'Forward')}<ArrowRight
						size={17}
						aria-hidden="true"
					/>
				</button>
			{/if}
		</div>
	</nav>
{/if}

<style>
	nav {
		z-index: 1;
		flex: none;
		align-self: center;
		margin: 4px 12px;
		max-width: calc(100% - 24px);
	}
	.capsule {
		position: relative;
		isolation: isolate;
		display: flex;
		flex-wrap: wrap;
		justify-content: center;
		border: 1px solid color-mix(in srgb, var(--blue) 33%, var(--line));
		border-radius: 999px;
		background: color-mix(in srgb, var(--blue) 5%, var(--surface));
		color: var(--ink);
		box-shadow: 0 2px 7px color-mix(in srgb, var(--blue) 13%, transparent);
	}
	.edge {
		position: absolute;
		inset: -1px;
		pointer-events: none;
		z-index: -1;
		border: 1px solid transparent;
		border-radius: inherit;
		animation: arrive 1180ms ease-out both;
	}
	@keyframes arrive {
		25% {
			border-color: color-mix(in srgb, var(--blue) 78%, var(--surface));
			box-shadow: 0 0 10px 1px color-mix(in srgb, var(--blue) 43%, transparent);
		}
	}
	/* One light pass per destination. Clip the rotating layer to the rim so
	   text and button states stay legible in both themes. */
	@supports (mask-composite: exclude) {
		@media (prefers-reduced-motion: no-preference) and (forced-colors: none) {
			.edge {
				overflow: hidden;
				border: 0;
				padding: 2px;
				mask: linear-gradient(white 0 0) content-box, linear-gradient(white 0 0);
				mask-composite: exclude;
				animation-name: pulse;
			}
			.edge::before {
				content: '';
				position: absolute;
				top: 50%;
				left: 50%;
				width: 148%;
				aspect-ratio: 1;
				background: conic-gradient(transparent 8%, var(--blue) 33%, #56cde6 38%,
					transparent 41% 58%, var(--blue) 83%, #56cde6 88%, transparent 91%);
				animation: orbit 1180ms ease-out both;
			}
		}
	}
	@keyframes pulse {
		0%, 100% { opacity: 0; }
		18%, 72% { opacity: 1; }
	}
	@keyframes orbit {
		from { transform: translate(-50%, -50%) rotate(-.14turn); }
		to { transform: translate(-50%, -50%) rotate(.86turn); }
	}
	button :global(svg) { color: var(--blue); }
	button {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		gap: 5px;
		min-height: 34px;
		padding: 0 12px;
		border-radius: 999px;
		font-weight: 650;
		font-size: 0.8rem;
	}
	button:hover {
		background: var(--paper);
	}
	button:focus-visible {
		outline: 2px solid var(--blue);
		outline-offset: 1px;
	}
	@media (pointer: coarse) {
		button {
			min-height: 44px;
		}
	}
	@media (prefers-reduced-motion: reduce), (forced-colors: active) {
		.edge {
			animation: none;
		}
	}
	@media print {
		nav {
			display: none;
		}
	}
</style>
