<script lang="ts">
	import { ArrowLeft } from '@lucide/svelte'
	import type { Navigation } from '../core/navigation.svelte'

	let {
		nav,
		zh,
		username,
		source = '',
		detail = false,
		zone = '',
		direct = false,
		archive = false,
	}: {
		nav: Navigation
		zh: boolean
		username?: string
		source?: string
		detail?: boolean
		zone?: string
		direct?: boolean
		archive?: boolean
	} = $props()
	const uid = $props.id()
</script>

<header class="transfer-head">
	<div class="caption">
		<div class="eyebrow digits"><span class="tape"></span> ASTERING / {archive ? 'ARCHIVE' : 'IMPORT'}</div>
		<h1>
			{#if archive}
				{direct ? (zh ? '下载数据包' : 'Download archive') : zh ? '导出个人数据' : 'Export personal data'}
			{:else}
				{zh ? '导入数据' : 'Import data'}{source ? ' · ' + source : ''}
			{/if}
		</h1>
		<p class="hint">@{username}{zone ? ' · ' + zone : ''}</p>
	</div>
	<svg class="stack" viewBox="0 0 282 132" fill="none" aria-hidden="true">
		<defs>
			<pattern id={uid + '-mesh'} width="4" height="4" patternUnits="userSpaceOnUse">
				<circle cx="1" cy="1" r=".72" fill="var(--muted)" />
			</pattern>
			<pattern
				id={uid + '-rail'}
				width="7"
				height="7"
				patternUnits="userSpaceOnUse"
				patternTransform="rotate(32)"
			>
				<path d="M1 0V7" stroke="var(--ink)" stroke-width="2" />
			</pattern>
		</defs>
		<path d="M7 79 175 6l103 45-168 75z" fill={'url(#' + uid + '-mesh)'} opacity=".46" />
		<g stroke="var(--line)" stroke-width=".8">
			<path d="m18 64 145-63m-51 131 166-74M59 1v116m159-93v108m-91-132v132m-29-129 162 71M10 73l130 57" />
			<path d="M7 81h269M13 18h223M73 114h186" stroke-dasharray="3 4" />
		</g>
		<g stroke="var(--muted)">
			<path d="M13 80h10m-5-5v10M54 18h10m-5-5v10m154 96h10m-5-5v10m33-43h10m-5-5v10" />
		</g>
		<path d="m69 83 63-28 91 40-63 28z" fill="var(--ink)" opacity=".15" />
		<g stroke="var(--ink)" stroke-width="1.3" stroke-linejoin="round">
			<path d="m56 74 64-28 88 38v10l-65 29-87-39z" fill="var(--paper)" />
			<path d="m56 74 87 38 65-28v10l-65 29-87-39z" fill="var(--ink)" />
			<path d="m143 112 65-28v10l-65 29z" fill="var(--dim)" />
			<path d="m69 70 51-22 75 32-52 23z" fill="var(--dim)" />
			<path d="m56 59 64-28 88 38v5l-65 29-87-39z" fill="var(--surface)" />
			<path d="m56 59 87 39 65-29M143 98v5" />
			<path d="m56 45 64-28 88 38v5l-65 29-87-39z" fill="var(--surface)" />
			<path d="m56 45 87 39 65-29M143 84v5" />
			<g class="label">
				<path d="m56 33 64-28 88 38v5l-65 29-87-39z" fill="var(--surface)" />
				<path d="m56 33 64-28 88 38-65 29z" fill="var(--accent)" />
				<path d="m143 72v5" />
				<path d="m72 33 48-21 39 17-48 21z" fill="#171819" stroke="none" />
				<path d="m115 20 2 9 23 2-23 2-2 10-3-10-22-2 22-2z" stroke="none" fill="#fff" />
				<path d="m124 51 41-18m-35 21 41-18m-34 21 41-18m-35 21 20-9" stroke="#171819" />
			</g>
			<path d="m71 86 13 6m5 2 5 2" stroke="var(--accent)" stroke-width="2.3" />
		</g>
		<path d="M11 103h31v7H11z" fill={'url(#' + uid + '-rail)'} />
		<path d="M215 17h42m-42 6h19" stroke="var(--blue)" stroke-width="1.5" />
		<g class={{ out: archive }} fill="var(--blue)">
			<path d="M232 43h9v16h7l-12 12-12-12h8z" />
			<path d="M232 36h9v4h-9z" />
		</g>
	</svg>
	<button
		class="action frame"
		onclick={() => nav.go(detail ? '/user/settings/migrate' : '/user/settings/general')}
	>
		<ArrowLeft size={16} />
		{detail ? (zh ? '选择其他来源' : 'Other sources') : zh ? '个人设置' : 'Account settings'}
	</button>
</header>

<style>
	.transfer-head {
		position: relative;
		isolation: isolate;
		display: grid;
		grid-template-columns: minmax(0, 1fr) clamp(170px, 26vw, 274px) auto;
		align-items: center;
		min-height: 132px;
		column-gap: clamp(8px, 2vw, 24px);
	}
	.transfer-head .caption {
		min-width: 0;
	}
	.transfer-head .eyebrow {
		display: flex;
		align-items: center;
		gap: 6px;
		letter-spacing: 0.08em;
		min-width: 0;
	}
	.transfer-head .tape {
		width: 2rem;
	}
	.transfer-head h1 {
		font-weight: 800;
		letter-spacing: -0.025em;
	}
	.transfer-head .action {
		min-height: 44px;
	}
	.stack {
		pointer-events: none;
		align-self: center;
		width: 100%;
		margin-block: -22px;
		max-height: 130px;
	}
	.out {
		transform-origin: 236px 54px;
		transform: rotate(180deg);
	}
	@media (prefers-reduced-motion: no-preference) {
		.label {
			animation: lower 0.52s var(--ease);
		}
	}
	@keyframes lower {
		from {
			transform: translateY(-7px);
		}
	}
	@media (max-width: 810px) {
		.transfer-head {
			grid-template-columns: minmax(0, 1fr) auto;
			min-height: 0;
		}
		.stack {
			position: absolute;
			width: 135px;
			right: 0;
			top: 0;
			margin: 0;
			opacity: 0.72;
		}
		.transfer-head .caption {
			grid-column: 1/-1;
		}
		.transfer-head h1,
		.transfer-head .eyebrow {
			max-width: calc(100% - 124px);
		}
		.transfer-head .hint {
			min-height: 1.55em;
			padding-inline-end: 124px;
		}
		.transfer-head .action {
			grid-column: 1/-1;
			justify-self: start;
			border: 0;
			padding: 0 6px;
			margin: -3px -6px -9px;
			color: var(--blue);
		}
	}
	@media (max-width: 450px) {
		.stack {
			width: 103px;
			top: 3px;
		}
		.transfer-head .tape {
			display: none;
		}
		.transfer-head .eyebrow {
			font-size: 0.68rem;
		}
		.transfer-head h1,
		.transfer-head .eyebrow {
			max-width: calc(100% - 84px);
		}
		.transfer-head .hint {
			padding-inline-end: 0;
		}
	}
	@media (max-width: 355px) {
		.stack {
			width: 83px;
		}
		.transfer-head h1 {
			max-width: none;
			padding-top: 16px;
		}
		.transfer-head .eyebrow {
			max-width: calc(100% - 70px);
		}
	}
</style>
