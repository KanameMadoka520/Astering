<script lang="ts">
	const columns = 48
	const depth = 14
	function point(column: number, row: number) {
		const u = column / columns
		const v = row / depth
		const west = 0.52 * Math.exp(-((u - 0.3 + v * 0.12) ** 2) / 0.015 - (v - 0.35) ** 2 / 0.37)
		const east = 0.67 * Math.exp(-((u - 0.84 + v * 0.15) ** 2) / 0.039 - (v - 0.23) ** 2 / 0.31)
		const shelf = 0.1 * Math.sin(u * 7 - v * 3) ** 2
		const scree = 0.03 * Math.sin(u * 69 + v * 9) + 0.026 * Math.sin(u * 24 - v * 4)
		const height = west + east + shelf + scree
		const x = u * 1112 + v * 60 - 90
		const y = 81 + v * 87 - 107 * height
		return { height, screen: Math.round(x) + ',' + Math.round(y * 10) / 10 }
	}
	const field = Array.from({ length: depth + 1 }, (_, row) =>
		Array.from({ length: columns + 1 }, (_, column) => point(column, row)),
	)
	const bands = field.slice(0, -1).map((current, row) => {
		const next = field[row + 1]
		const shades = ['', '', '', '', '']
		for (let column = 0; column < columns; column++) {
			const northwest = current[column],
				northeast = current[column + 1]
			const southwest = next[column],
				southeast = next[column + 1]
			const light = (east: number, south: number) =>
				Math.max(0, Math.min(4, Math.floor(2.5 + east * 43 - south * 19)))
			const upper = light(northeast.height - northwest.height, southwest.height - northwest.height)
			const lower = light(southeast.height - southwest.height, southeast.height - northeast.height)
			shades[upper] += 'M' + northwest.screen + 'L' + northeast.screen + 'L' + southwest.screen + 'Z'
			shades[lower] += 'M' + northeast.screen + 'L' + southeast.screen + 'L' + southwest.screen + 'Z'
		}
		return { shades, contour: 'M' + next.map((coordinate) => coordinate.screen).join('L') }
	})
</script>

<svg class="relief-stock" viewBox="0 0 1000 178" preserveAspectRatio="none" aria-hidden="true">
	<path class="edge" d="M0 25H1000M0 49H1000M0 73H1000M0 97H1000" />
	<path class="crest" d={'M' + field[0].map((coordinate) => coordinate.screen).join('L')} />
	{#each bands as band, index}
		{#each band.shades as shade, value}
			<path class="facet" style:--shade={value * 15 + '%'} d={shade} />
		{/each}
		<path
			class={['contour', { major: index % 4 === 3 }]}
			d={band.contour}
			vector-effect="non-scaling-stroke"
		/>
	{/each}
	<path class="trim" d="M18 28V12H46M952 12H982V28M18 149V166H46M952 166H982V149" />
</svg>

<style>
	.relief-stock {
		position: absolute;
		inset: 0;
		width: 100%;
		height: 100%;
		pointer-events: none;
	}
	.edge,
	.trim,
	.crest,
	.contour {
		fill: none;
		stroke: var(--survey-rule);
	}
	.edge {
		stroke-dasharray: 2 7;
	}
	.trim,
	.crest {
		stroke-width: 1.5;
	}
	.facet {
		fill: color-mix(in srgb, var(--survey-land), var(--survey-light) var(--shade));
	}
	.contour {
		stroke-opacity: 0.48;
		stroke-width: 0.55;
	}
	.contour.major {
		stroke-opacity: 0.75;
		stroke-width: 0.85;
	}
	@media (forced-colors: active) {
		.relief-stock {
			visibility: hidden;
		}
	}
</style>
