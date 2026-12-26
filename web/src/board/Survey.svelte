<script lang="ts" module>
	// Static print layer. Vary successive profiles around a shared ridge, with no animation loop.
	const profiles = Array.from({ length: 28 }, (_, i) => {
		const points: string[] = []
		for (let x = -8; x <= 1456; x += 8) {
			const phase = x - 1.8 * i
			const ridge =
				Math.sin(phase / 87) * 55 +
				Math.cos(phase / 33) * 11 +
				Math.sin((x + i) / 17) * 4 +
				Math.sin(x / 8.5) * 1.7
			const y = 116 + 8.8 * i + ridge + 25 * Math.sin(x / 107 + i / 17)
			points.push(x + ',' + Math.round(y))
		}
		return points.join(' ')
	})
</script>

<svg class="survey" viewBox="0 0 1440 300" preserveAspectRatio="xMidYMax slice" aria-hidden="true">
	<g stroke="currentColor" fill="none">
		{#each profiles as points, i}
			<polyline {points} stroke-width={i % 5 === 0 ? 1.1 : 0.6} />
		{/each}
		<path
			d="M-20 247 C192 187 228 261 359 238 C672 184 817 307 1098 228 S1361 220 1450 175"
			stroke-width="1.5"
			stroke-dasharray="2 4"
		/>
	</g>
	<g fill="currentColor">
		{#each [90, 275, 460, 645, 830, 1015, 1200, 1385] as x}
			<path transform={'translate(' + x + ' 256)'} d="M-6 -1H-1V-6H1V-1H6V1H1V6H-1V1H-6Z" />
		{/each}
	</g>
</svg>

<style>
	.survey {
		position: absolute;
		left: 0;
		right: 0;
		bottom: 0;
		width: 100%;
		height: min(320px, 44%);
		color: var(--ink);
		opacity: 0.145;
		mask-image: linear-gradient(transparent 0, black 84%);
		pointer-events: none;
		z-index: -1;
	}
	@media (max-width: 760px) {
		.survey {
			height: 29%;
			opacity: 0.1;
		}
	}
	@media (forced-colors: active), print {
		.survey {
			display: none;
		}
	}
</style>
