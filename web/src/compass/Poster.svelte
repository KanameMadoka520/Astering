<script lang="ts">
	import { attachPhoto } from './media'
	import { X, Maximize2 } from '@lucide/svelte'
	import type { Context, SpaceForm } from './model'
	let {
		lang,
		session,
		space = 0,
		theme,
		title,
		motto,
		file = 0,
		x = 50,
		y = 50,
		scrim = 'medium',
		show,
		expanded = false,
		onfailure,
	}: Pick<Context, 'lang' | 'session'> & {
		space?: number
		theme: SpaceForm['theme']
		title: string
		motto: string
		file?: number
		x?: number
		y?: number
		scrim?: SpaceForm['background_scrim']
		show?: () => void
		expanded?: boolean
		onfailure?: (state: boolean) => void
	} = $props()
	let zh = $derived(lang === 'zh-CN')
	const uid = $props.id()
	let failed = $state(false)
	function background(img: HTMLImageElement) {
		failed = false
		return attachPhoto(
			session,
			space,
			file,
			img,
			() => {
				failed = true
				onfailure?.(true)
			},
			() => {
				onfailure?.(false)
			},
		)
	}
	const tracks = [0, 19, -34, 62]
	const radius = [69, 93, 154, 168, 190, 224, 242, 268]
	const dots = Array.from({ length: 94 }, (_, i) => ({
		x: ((i * 177.37) % 570).toFixed(1),
		y: (i * i * 31 + 77) % 340,
		r: i % 8 === 0 ? 1 : 0.56,
	}))
</script>

<div class={['poster', { expanded }]} data-theme={theme}>
	{#if file && space}
		<img class={{ hidden: failed }} alt="" style:object-position={x + '% ' + y + '%'} {@attach background} />
		<div class="veil" style:--opacity={scrim === 'strong' ? 0.69 : scrim === 'soft' ? 0.19 : 0.4}></div>
	{/if}
	{#if (!file || failed) && !expanded}
		<svg viewBox="0 0 612 340" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
			<defs>
				<pattern width="3" height="3" id={uid + '-tone'} patternUnits="userSpaceOnUse">
					<circle cx="1" cy="1" r=".72" fill="currentColor" />
				</pattern>
				<linearGradient id={uid + '-shadow'} x1="13%" y1="0%" x2="95%" y2="100%">
					<stop stop-color="#f8ecd0" /><stop offset=".25" stop-color="#ede7d2" /><stop
						offset=".48"
						stop-color="#d5ddbc"
					/><stop offset=".49" stop-color="var(--cs-mid)" /><stop offset="1" stop-color="var(--cs-deep)" />
				</linearGradient>
				<path id={uid + '-hour'} d="M0 -189V-178" />
			</defs>
			{#each dots as d}
				<circle cx={d.x} cy={d.y} r={d.r} fill="currentColor" opacity=".8" />
			{/each}
			<g transform="translate(349 172) rotate(-17)">
				<g fill="none" stroke="currentColor" stroke-width=".76">
					{#each radius as r}<circle
							{r}
							opacity={r === 190 ? 0.89 : 0.39}
							stroke-dasharray={r === 224 ? '1 4' : undefined}
						/>{/each}
					<path d="M-336 0H330 M0 -270V260" opacity=".58" />
					{#each Array(48) as _, i}
						<use
							href={'#' + uid + '-hour'}
							transform={'rotate(' + i * 7.5 + ')'}
							opacity={i % 4 ? 0.42 : 0.96}
						/>
					{/each}
					<circle r="176" stroke-dasharray=".9 3.7" stroke-width="4" opacity=".72" />
					{#each tracks as n}
						<ellipse rx="273" ry="45" transform={'rotate(' + n + ')'} opacity=".54" />
					{/each}
				</g>
				<circle r="72" fill={'url(#' + uid + '-shadow)'} />
				<circle r="72" opacity=".85" fill={'url(#' + uid + '-tone)'} />
				<circle r="69" fill="none" stroke="#fffde6" stroke-width=".8" />
				<g stroke="var(--cs-hot)" stroke-width="1" fill="none">
					<path d="M-72 0Q-5 56 72 0M-72 0Q5 85 72 0M0-72Q-66 0 0 72M0-72Q66 0 0 72" />
					<path d="M-163 0A163 43 0 0 0 163 0" transform="rotate(-9)" stroke-width="5" />
					<path d="M-257 1Q0 68 257 1" transform="rotate(19)" />
				</g>
				<g fill="var(--cs-hot)">
					<circle cx="-108" cy="-111" r="13" />
					<circle cx="-182" cy="49" r="5" />
					<circle cx="155" cy="97" r="8" />
					<path transform="translate(129 -116)" d="M0-33L5-4 30 0 5 4 0 33-5 4-30 0-5-4Z" />
				</g>
				<path d="M-108-126V-141H-224 M155 106V148H249" fill="none" stroke="currentColor" opacity=".75" />
			</g>
		</svg>
	{/if}
	<div class="type">
		<small class="digits">
			ASTERING / {zh ? '星图' : 'COMPASS'}
			{space ? ' · № ' + String(space).padStart(3, '0') : ''}
		</small>
		<h1>{title || '—'}</h1>
		{#if motto}<p>{motto}</p>{/if}
	</div>
	{#if show}<button class="action launch" aria-expanded={expanded} onclick={show}>
			{#if expanded}<X size={17} /><span>{zh ? '收起星图仪' : 'Close atlas'}</span>{:else}<Maximize2
					size={15}
				/>{zh ? '星图仪' : 'Open atlas'}{/if}
		</button>{/if}
</div>

<style>
	.poster {
		position: relative;
		isolation: isolate;
		overflow: hidden;
		background: linear-gradient(112deg, var(--cs-deep) 10%, var(--cs-mid));
		color: #fffcf1;
		display: grid;
		align-items: center;
		min-height: clamp(196px, 18.5cqw, 310px);
		border-block: 1px solid #0008;
	}
	.poster::before,
	.poster::after {
		content: '';
		position: absolute;
		inset: 0;
		pointer-events: none;
	}
	.poster::before {
		background-image:
			linear-gradient(0deg, #ffffff11 1px, transparent 1px),
			linear-gradient(90deg, #ffffff11 1px, transparent 1px);
		background-size: 35px 35px;
		z-index: -3;
	}
	.poster::after {
		z-index: -1;
		background: linear-gradient(90deg, var(--cs-deep) 0%, transparent 68%);
	}
	img,
	.veil,
	svg {
		position: absolute;
		height: 100%;
		width: 100%;
		inset: 0;
		z-index: -2;
	}
	svg {
		width: 63%;
		left: auto;
		color: #f8eaca;
	}
	img {
		object-fit: cover;
	}
	@media print {
		.poster {
			background: white;
			color: #151c26;
			min-height: 0;
			border-color: currentColor;
		}
		.poster img,
		.poster svg,
		.poster .veil,
		.poster::before,
		.poster::after,
		.poster .launch {
			display: none;
		}
		.poster .type,
		.poster .type small {
			color: inherit;
			width: 100%;
		}
	}
	.hidden {
		opacity: 0;
	}
	.veil {
		background: var(--cs-deep);
		opacity: var(--opacity);
	}
	.type {
		padding: clamp(18px, 2.4cqw, 40px);
		width: min(70%, 65rem);
		text-shadow: 0 1px 5px #0005;
	}
	small {
		color: var(--cs-hot);
		font: 700 0.77rem/1.5 monospace;
		letter-spacing: 0.13em;
	}
	h1 {
		font: 740 clamp(1.86rem, 4.2cqw, 4rem)/1.22 var(--book);
		margin: 0.35em 0 0;
		text-wrap: pretty;
		letter-spacing: -0.02em;
	}
	p {
		white-space: pre-line;
		text-wrap: pretty;
		line-height: 1.75;
		margin: 0.88em 0 0;
		font: 500 clamp(0.95rem, 1.2cqw, 1.25rem)/1.7 var(--book);
		max-width: 37em;
	}
	.launch {
		position: absolute;
		bottom: 13px;
		right: 13px;
		background: #fcfaf2;
		color: #151c26;
		min-height: 44px;
		padding-inline: 16px;
	}
	.launch:hover,
	.launch[aria-expanded='true'] {
		background: var(--cs-hot) !important;
		color: #151c26 !important;
	}
	@container compass (max-width:680px) {
		.type {
			width: 100%;
			padding-bottom: 66px;
		}
		svg {
			width: 54%;
			right: 0;
			opacity: 0.96;
		}
		.poster::after {
			background: linear-gradient(90deg, var(--cs-deep) 10%, transparent 92%);
		}
		.poster:not(.expanded) .launch {
			left: 16px;
			right: auto;
		}
		.poster:not(.expanded) small {
			letter-spacing: 0.07em;
			font-size: 0.68rem;
		}
		.poster:not(.expanded) h1 {
			max-width: 77%;
		}
		.poster:not(.expanded) p {
			max-width: 68%;
			font-size: 0.91rem;
		}
		.poster:not(.expanded) .type {
			padding: 16px 16px 68px;
		}
		.poster:has(img)::after {
			background: linear-gradient(90deg, #000a, #0002);
		}
	}
	.expanded {
		min-height: 0;
		display: flex;
		align-items: center;
		gap: 12px;
		padding: 8px 14px;
	}
	.expanded .type {
		display: flex;
		flex: 1;
		align-items: center;
		min-width: 0;
		gap: clamp(10px, 2cqw, 26px);
		padding: 0;
	}
	.expanded .type small {
		flex: none;
	}
	.expanded h1 {
		font-size: 1.16rem;
		margin: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.expanded p {
		display: none;
	}
	.expanded .launch {
		position: static;
		flex: none;
	}
	@container compass (max-width:820px) {
		.expanded {
			padding: 4px 6px 4px 12px;
		}
		.expanded .type small {
			display: none;
		}
		.expanded h1 {
			font-size: 1rem;
		}
		.expanded .launch {
			font-size: 0.81rem;
			padding-inline: 9px;
			min-height: 44px;
		}
	}
	@container compass (width<16rem) {
		.poster:not(.expanded) svg {
			inset: auto 0 0 auto;
			width: 46%;
			height: 130px;
		}
		.poster:not(.expanded) h1,
		.poster:not(.expanded) p {
			max-width: 100%;
		}
		.poster:not(.expanded) h1 {
			font-size: 1.55rem;
		}
		.poster:not(.expanded) .type {
			padding-bottom: 105px;
		}
		.expanded .launch {
			min-width: 44px;
			justify-content: center;
		}
		.expanded .launch span {
			position: absolute;
			width: 1px;
			height: 1px;
			overflow: hidden;
			clip-path: inset(50%);
		}
	}
</style>
