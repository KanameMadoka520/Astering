<script lang="ts">
	import { ArrowUpRight, Search } from '@lucide/svelte'

	let {
		zh,
		go,
		search,
	}: {
		zh: boolean
		go: (e: MouseEvent, url: string) => void
		search: (event: MouseEvent) => void
	} = $props()
</script>

<section class="missing" aria-labelledby="lost-title" data-missing>
	<div class="sheet">
		<div class="legend" aria-hidden="true">
			<span>ASTERING</span>
			<i></i>
			<span>404 / 01</span>
		</div>
		<div class="plot">
			<svg class="orbit" viewBox="0 0 450 340" fill="none" stroke="currentColor" aria-hidden="true">
				<defs>
					<pattern id="lost-halftone" width="4" height="4" patternUnits="userSpaceOnUse">
						<circle cx="2" cy="2" r="0.8" fill="currentColor" stroke="none" />
					</pattern>
				</defs>
				<g stroke-width=".8" opacity=".44">
					<path d="M7 170H443 M224 0V340 M33 294L417 46" stroke-dasharray="2 4" />
					<circle cx="224" cy="170" r="148" />
					<circle cx="224" cy="170" r="141" stroke-width="6" stroke-dasharray="1 9.067" />
					<path d="M17 29V19H27 M423 19H433V29 M17 311V321H27 M423 321H433V311" />
				</g>
				<g transform="rotate(-27 224 170)">
					<ellipse cx="224" cy="170" rx="216" ry="62" stroke-dasharray="5 6" />
					<ellipse cx="224" cy="170" rx="199" ry="54" />
					<circle cx="224" cy="170" r="105" fill="var(--surface)" />
					<path
						d="M224 65a105 105 0 0 1 0 210c83 -27 83 -183 0 -210Z"
						fill="url(#lost-halftone)"
						stroke="none"
					/>
					{#each [27, 61, 89] as r}
						<ellipse cx="224" cy="170" rx={r} ry="105" stroke-width="0.75" />
					{/each}
					{#each [0, 33, 64, 88] as offset}
						{#each offset === 0 ? [0] : [-offset, offset] as y}
							<ellipse
								cx="224"
								cy={170 + y}
								rx={Math.sqrt(105 ** 2 - y ** 2)}
								ry={(105 - offset) * 0.18}
								stroke-width=".8"
							/>
						{/each}
					{/each}
					<path d="M25 170a199 54 0 0 0 398 0" stroke="var(--surface)" stroke-width="8" />
					<path d="M25 170a199 54 0 0 0 398 0" stroke-width="2.25" />
					<circle cx="69" cy="204" r="6" fill="currentColor" />
				</g>
				<g class="star" transform="translate(358 103)">
					<path d="M-50 0H50 M0 -50V50" stroke-dasharray="3 4" />
					<circle r="33" fill="var(--surface)" stroke-dasharray="27 4 2 4" />
					<path
						d="M0 -37Q4 -5 34 0Q4 4 0 37Q-4 4 -34 0Q-4 -5 0 -37Z"
						fill="var(--accent)"
						stroke="var(--hot)"
						stroke-width="1.75"
					/>
				</g>
			</svg>
			<div class="message">
				<strong aria-hidden="true">404</strong>
				<h1 id="lost-title">{zh ? '找不到这个页面' : 'Page not found'}</h1>
				<p>
					{zh
						? '链接可能已失效。你可以回到工作台，或搜索项目和任务。'
						: 'This link may be out of date. Go to your workspace or search for a project or task.'}
				</p>
				<div class="controls">
					<a class="action primary" data-missing-home href="/" onclick={(e) => go(e, '/')}>
						{zh ? '返回工作台' : 'Open workspace'}
						<ArrowUpRight size={18} />
					</a>

					<button class="action frame" data-missing-search onclick={search}>
						<Search size={17} />{zh ? '搜索' : 'Search'}
					</button>
				</div>
			</div>
		</div>
		<div class="scale" aria-hidden="true"></div>
	</div>
</section>

<style>
	.missing {
		flex: 1;
		overflow: auto;
		container-type: inline-size;
		display: flex;
		padding: clamp(14px, 3vw, 54px);
		background: var(--surface);
	}
	.sheet {
		width: min(100%, 1000px);
		margin: auto;
	}
	.legend {
		display: flex;
		align-items: center;
		gap: 12px;
		border-top: 2px solid currentColor;
		padding-top: 11px;
		font: 560 0.72rem/1.3 var(--mono);
		letter-spacing: 0.025em;
	}
	.legend i {
		width: 53px;
		height: 10px;
		margin-right: auto;
		background: repeating-linear-gradient(-54deg, var(--hot) 0 4px, var(--accent) 4px 8px);
	}
	.scale {
		border-bottom: 1px solid currentColor;
		margin-block-start: 16px;
		height: 10px;
		background:
			repeating-linear-gradient(90deg, currentColor 0 1px, transparent 1px 48px),
			repeating-linear-gradient(90deg, var(--line) 0 1px, transparent 1px 8px) left bottom / 100% 5px
				no-repeat;
	}
	.plot {
		display: grid;
		grid-template-columns: minmax(0, 0.88fr) minmax(0, 1.12fr);
		align-items: center;
		gap: 3%;
		padding: clamp(24px, 6cqi, 64px) 0;
	}
	.orbit {
		width: 100%;
		grid-column: 2;
		grid-row: 1;
	}
	.message {
		grid-column: 1;
		grid-row: 1;
	}
	.message strong {
		display: block;
		font: 880 clamp(6.5rem, 15.2cqi, 10.5rem)/0.87 var(--display);
		letter-spacing: -0.025em;
	}
	h1 {
		font: 780 clamp(1.55rem, 3.8cqi, 2.4rem)/1.2 var(--display);
		margin: 0.45em 0 0.4em;
	}
	p {
		font-size: 1rem;
		line-height: 1.65;
		max-width: 37ch;
		margin: 0 0 1.3em;
		color: var(--muted);
	}
	.controls {
		display: flex;
		gap: 10px;
		flex-wrap: wrap;
	}
	.action {
		min-height: 44px;
		height: auto;
	}
	@container (width < 660px) {
		.plot {
			grid-template-columns: minmax(0, 1fr);
			gap: 12px;
		}
		.orbit {
			grid-column: 1;
			width: min(90%, 310px, 40dvh);
			justify-self: center;
		}
		.message {
			grid-row: 2;
		}
		.message strong {
			font-size: clamp(4.3rem, 15cqi, 6.6rem);
		}
		.controls .action {
			flex-grow: 1;
			padding-inline: 8px;
		}
	}
	@media (prefers-reduced-motion: no-preference) {
		.orbit {
			animation: arrive 0.48s var(--ease) both;
		}
		@keyframes arrive {
			from {
				opacity: 0;
				transform: translateY(6px) rotate(4deg);
			}
		}
	}
</style>
