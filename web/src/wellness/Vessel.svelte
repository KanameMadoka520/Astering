<script lang="ts">
	let { amount, goal }: { amount: number; goal: number } = $props()
	const id = $props.id()
	// No water goal means an uncalibrated illustration, never a fake percentage.
	const level = $derived(goal ? Math.min(1, amount / goal) : amount ? 0.53 : 0)
</script>

<svg viewBox="0 0 174 148" fill="none" aria-hidden="true" class="journal-vessel">
	<defs>
		<clipPath id={id + '-glass'}><path d="M43 23Q87 36 131 23L119 119C118 132 56 132 55 119Z" /></clipPath>
		<pattern id={id + '-dots'} width="4" height="4" patternUnits="userSpaceOnUse">
			<circle cx="1" cy="1" r=".65" fill="currentColor" />
		</pattern>
		<linearGradient id={id + '-water'} x2=".95" y2=".3">
			<stop stop-color="#57d2d2" /><stop offset=".58" stop-color="#2aa9c3" /><stop
				offset="1"
				stop-color="#11728e"
			/>
		</linearGradient>
	</defs>
	<ellipse cx="92" cy="130" rx="57" ry="9" fill={'url(#' + id + '-dots)'} opacity=".46" />
	<path
		d="M12 127H166M17 25H31m-7-7v14M140 112h19m-9-9v18"
		stroke="currentColor"
		opacity=".5"
		stroke-width=".8"
	/>
	<ellipse
		cx="87"
		cy="22"
		rx="47"
		ry="9.5"
		stroke="currentColor"
		stroke-width="1.5"
		fill="var(--surface)"
		fill-opacity=".72"
	/>
	<path
		d="M40 22 52 122C54 138 120 138 122 122L134 22"
		fill="var(--surface)"
		fill-opacity=".45"
		stroke="currentColor"
		stroke-width="1.65"
	/>
	<g clip-path={'url(#' + id + '-glass)'}>
		<g class="fill" style:transform={'translateY(' + (level ? 119 - 87 * level : 147) + 'px)'}>
			<path d="M30 2Q49-13 88-5T145-7V126H30Z" fill="#6ac6d5" opacity=".5" />
			<path d="M30-1Q56 11 89 0T145 3V126H30Z" fill={'url(#' + id + '-water)'} />
			<path d="M29-1Q56 11 89 0T145 3" stroke="#dcffff" stroke-width="2.3" />
			<path d="M29 5Q64 16 92 5T145 9V130H29Z" fill={'url(#' + id + '-dots)'} opacity=".28" />
			<g fill="none" stroke="#e0fcff" opacity=".94">
				<circle cx="103" cy="23" r="3.3" /><circle cx="96" cy="34" r="1.8" /><circle
					cx="81"
					cy="52"
					r="4.3"
				/><circle cx="105" cy="64" r="1.8" />
			</g>
		</g>
		<path d="M50 24 61 118M56 23 62 70" stroke="#f8ffff" stroke-width="3" opacity=".76" />
		<path d="M124 23 113 124" stroke="currentColor" stroke-width="7" opacity=".12" />
	</g>
	<path d="M54 118Q86 132 120 118" stroke="currentColor" opacity=".48" />
	{#each Array(11) as _, i}
		<path
			d={'M' + (131 - i) + ' ' + (34 + 8.4 * i) + 'h' + (i % 5 === 0 ? 13 : 7)}
			stroke="currentColor"
			stroke-width={i % 5 === 0 ? 1.5 : 0.9}
		/>
	{/each}
	<circle cx="148" cy="34" r="2" fill="currentColor" />
	{#if goal > 0 && amount >= goal}
		<circle cx="122" cy="103" r="16" fill="var(--well-blue)" stroke="var(--surface)" stroke-width="3" />
		<path
			d="m115 103 5 5 10-11"
			stroke="var(--surface)"
			stroke-width="3"
			stroke-linecap="round"
			stroke-linejoin="round"
		/>
	{/if}
</svg>

<style>
	.fill {
		transition: transform 0.53s cubic-bezier(0.2, 0.82, 0.22, 1.08);
	}
	@media (prefers-reduced-motion: reduce) {
		.fill {
			transition: none;
		}
	}
</style>
