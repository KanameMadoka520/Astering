<script lang="ts">
	import { ArrowLeft } from '@lucide/svelte'

	let {
		kind,
		title,
		summary,
		back,
		returnTo,
	}: {
		kind: 'bots' | 'project' | 'account'
		title: string
		summary: string
		back: string
		returnTo: () => void
	} = $props()
	const id = $props.id()
</script>

<header class="relay">
	<div class="purpose">
		<span class="digits">
			<span class="tape"></span> ASTERING / {kind === 'bots'
				? 'BOTS'
				: kind === 'project'
					? 'PROJECT'
					: 'EVENTS'}
		</span>
		<h1>{title}</h1>
		<p class="hint"><bdi>{summary}</bdi></p>
	</div>
	<svg
		class="drawing"
		viewBox="0 0 220 124"
		fill="none"
		stroke="currentColor"
		stroke-linejoin="round"
		aria-hidden="true"
	>
		<defs>
			<pattern width="5" height="5" {id} patternUnits="userSpaceOnUse">
				<path d="M.8.8h1.2" stroke="var(--line)" stroke-width="1.25" />
			</pattern>
		</defs>
		<path d="M13 18H201V106H13z" fill={'url(#' + id + ')'} stroke="none" />
		<path d="M8 16h205M8 107h205M23 9v107M194 9v107" stroke="var(--line)" />
		<path d="M16 16h14m-7-7v14m164 84h14m-7-7v14M24 96h16M179 25h15" />
		{#if kind === 'bots'}
			<path d="m45 94 63-25 64 25-63 25z" fill="var(--line)" stroke="none" />
			<g stroke-width="1.35">
				<path d="M52 51v38l58 24V75Z" fill="var(--paper)" />
				<path d="m110 75 55-22v38l-55 22Z" fill="var(--ink)" />
				<path d="m52 51 54-22 59 24-55 22Z" fill="var(--surface)" />
				<path d="m66 50 40-16 45 19-40 16Z" fill="var(--accent)" />
				<path d="m75 52 24-10m-19 12 24-10m-19 12 24-10m-19 12 24-10" stroke="var(--hot)" />
				<path d="M129 47V16" stroke-width="2.4" />
				<path d="m119 47 10-4 10 4-10 4Z" fill="var(--ink)" />
				<circle cx="129" cy="16" r="6" fill="var(--accent)" />
				<path
					class="signal"
					d="M138 10q8 6 0 12m5-16q13 10 0 20M120 10q-8 6 0 12m-5-16q-13 10 0 20"
					stroke="var(--blue)"
					stroke-width="2.1"
				/>
				<path d="M60 62v18l42 17V79Z" fill="var(--ink)" />
				<path d="m70 71 5 2v8l-5-2zm17 7 5 2v8l-5-2z" stroke="none" fill="var(--accent)" />
				<path d="M118 81l38-15v18l-38 15zm8 4 22-9m-22 14 14-6" stroke="var(--surface)" />
				<path d="M59 85l11 5m5 2 7 3M41 63l-5 2v9l5 2zm136 2 5 2v9l-5 2Z" />
			</g>
		{:else}
			<g stroke-width="2">
				<path d="M31 34h18l27 28m-45 0h150M31 90h18l27-28" stroke="var(--blue)" />
				<path d="M25 29h10v10H25z M25 57h10v10H25z M25 85h10v10H25z" fill="var(--surface)" />
				<circle cx="106" cy="62" r="36" fill="var(--paper)" />
				<circle cx="106" cy="62" r="30" fill="var(--accent)" stroke-dasharray="31 4 2 4" />
				<path d="m85 49 21-10 21 10v26l-21 10-21-10Z" fill="var(--surface)" />
				<path d="m85 49 21 11 21-11m-21 11v25" />
				<path d="m106 60 21-11v26l-21 10Z" fill="var(--ink)" />
				<path class="signal" d="m156 55 7 7-7 7m10-14 7 7-7 7" stroke-width="3" />
				<path d="m194 42 17 20-17 20-17-20Z" fill="var(--accent)" />
				<path d="M191 58h6v8h-6z" fill="var(--hot)" stroke="var(--hot)" />
			</g>
		{/if}
		<path d="M17 107h15m4 0h9M170 16h15" stroke-width="3" />
	</svg>
	<button class="action frame" onclick={returnTo}><ArrowLeft size={16} />{back}</button>
</header>

<style>
	.relay {
		display: grid;
		position: relative;
		grid-template-columns: minmax(0, 1fr) clamp(144px, 17vw, 208px) auto;
		gap: 18px;
		overflow: hidden;
	}
	.relay .purpose {
		min-width: 0;
	}
	.relay .hint {
		margin: 0;
		line-height: 1.55;
	}
	.relay .digits {
		letter-spacing: 0.07em;
		font-weight: 600;
	}
	.relay .action {
		min-height: 44px;
	}
	.drawing {
		width: 100%;
		margin: -16px 0;
		pointer-events: none;
	}
	@media (prefers-reduced-motion: no-preference) {
		.signal {
			animation: power 0.45s ease-out both;
		}
	}
	@keyframes power {
		from {
			opacity: 0;
		}
		to {
			opacity: 1;
		}
	}
	@media (max-width: 850px) {
		.relay {
			display: block;
		}
		.drawing {
			position: absolute;
			width: 135px;
			right: 4px;
			top: 3px;
			margin: 0;
		}
		.relay h1,
		.relay .digits {
			display: block;
			max-width: calc(100% - 122px);
		}
		.relay .hint {
			margin-top: 14px;
		}
		.relay .action {
			margin: 3px -6px -9px;
			padding: 0 6px;
			border: none;
			color: var(--blue);
		}
	}
	@media (max-width: 560px) {
		.drawing {
			width: 93px;
		}
		.relay .digits {
			font-size: 0.68rem;
		}
		.relay .tape {
			display: none;
		}
		.relay h1,
		.relay .digits {
			max-width: calc(100% - 80px);
		}
		.relay .hint {
			margin-top: 8px;
		}
	}
	@media (max-width: 360px) {
		.drawing {
			width: 78px;
		}
		.relay h1 {
			max-width: none;
			padding-top: 16px;
		}
	}
</style>
