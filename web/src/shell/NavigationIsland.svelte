<script lang="ts">
	import { localize } from '../i18n/messages.svelte'
	import { ArrowLeft, ArrowRight, CornerUpLeft } from '@lucide/svelte'
	import type { Island } from './island.svelte'

	let { island, compact = false }: { island: Island; compact?: boolean } = $props()
	const choices = $derived(island.choices)
	const { zh, nav, enabled } = $derived(island.source)
	const section = $derived(
		['tab', 'scope', 'view', 'type', 'project', 'task'].map((key) => nav.url.searchParams.get(key)).join('|'),
	)
	const back = $derived(
		choices.back
			? localize('navigation.history.back', zh ? '返回' : 'Back')
			: localize('navigation.history.up', zh ? '上一级' : 'Up one level'),
	)
	const forward = $derived(localize('navigation.history.forward', zh ? '前进' : 'Forward'))
</script>

{#if enabled && (choices.back || choices.forward || choices.parent)}
	<nav
		data-navigation-island
		class={{ compact }}
		aria-label={localize('navigation.history.title', zh ? '站内导航' : 'Site navigation')}
	>
		<div class="capsule">
			{#key nav.url.pathname + '|' + section}
				<span class="edge" aria-hidden="true"></span>
			{/key}
			{#if choices.back || choices.parent}
				<button type="button" aria-label={back} title={back} onclick={() => island.go('back')}>
					{#if choices.back}
						<ArrowLeft size={17} aria-hidden="true" />
					{:else}
						<CornerUpLeft size={17} aria-hidden="true" />
					{/if}
					<span>{back}</span>
				</button>
			{/if}
			{#if choices.forward}
				<button type="button" aria-label={forward} title={forward} onclick={() => island.go('forward')}>
					<span>{forward}</span><ArrowRight size={17} aria-hidden="true" />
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
	nav.compact {
		margin: 0 4px;
		max-width: none;
	}
	.compact .capsule {
		flex-wrap: nowrap;
	}
	@media (max-width: 480px) {
		.compact button {
			min-width: 42px;
			padding-inline: 8px;
		}
		.compact button span {
			display: none;
		}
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
