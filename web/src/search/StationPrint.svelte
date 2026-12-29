<script module lang="ts">
	import type { Station } from './stations'

	// Isometric cutaways, drawn only for the selected station. These marks
	// are illustrations, never estimates of task counts or project status.
	const ink = '#20282e',
		white = '#f3f5f2',
		alloy = '#b9c3c9',
		shade = '#707e88',
		signal = '#ffed00'
	const xy = (x: number, y: number, z: number) =>
		[(x - y) * 0.9, (x + y) * 0.43 - z].map((v) => Math.round(v * 10) / 10).join(' ')
	const contour = Array.from({ length: 19 }, (_, r) => {
		const points = Array.from({ length: 76 }, (_, j) => {
			const x = j * 6 - 225
			const y =
				28 +
				Math.sin(j * 0.32 + r * 0.17) * 7 +
				4 * Math.cos(j * 0.85 + r * 0.25) +
				37 * Math.cos(j * 0.164 + r * 0.035) +
				2 * Math.cos(j * 2.35) -
				r * 9
			return x + ' ' + Math.round(y)
		})
		return 'M' + points.join('L')
	}).join('')
</script>

<script lang="ts">
	let { station }: { station: Station } = $props()
</script>

{#snippet block(
	x: number,
	y: number,
	z: number,
	w: number,
	d: number,
	h: number,
	top = white,
	l = alloy,
	r = shade,
)}
	<path
		d={'M' +
			xy(x, y + d, z) +
			'L' +
			xy(x + w, y + d, z) +
			'L' +
			xy(x + w, y + d, z + h) +
			'L' +
			xy(x, y + d, z + h) +
			'Z'}
		fill={l}
	/>
	<path
		d={'M' +
			xy(x + w, y, z) +
			'L' +
			xy(x + w, y + d, z) +
			'L' +
			xy(x + w, y + d, z + h) +
			'L' +
			xy(x + w, y, z + h) +
			'Z'}
		fill={r}
	/>
	<path
		d={'M' +
			xy(x, y, z + h) +
			'L' +
			xy(x + w, y, z + h) +
			'L' +
			xy(x + w, y + d, z + h) +
			'L' +
			xy(x, y + d, z + h) +
			'Z'}
		fill={top}
	/>
{/snippet}

{#snippet unlit(x: number, y: number, z: number, w: number, d: number, fill: string)}
	<path
		d={'M' + xy(x, y, z) + 'L' + xy(x + w, y, z) + 'L' + xy(x + w, y + d, z) + 'L' + xy(x, y + d, z) + 'Z'}
		stroke="none"
		{fill}
	/>
{/snippet}

<svg aria-hidden="true" viewBox="-200 -137 400 225" fill="none" class="cutaway">
	<path d={contour} stroke="#87999e" stroke-width=".92" opacity=".42" />
	<path d="M-203 36h48l28 -17h68M203 -48h-31l-57 43H60" stroke="#151b21" stroke-width="8" />
	<path d="M-203 36h48l28 -17h68M203 -48h-31l-57 43H60" stroke={signal} stroke-width="2.4" />
	<path d="M-170 -46h24m-12 -12v24M142 32h24m-12 -12v24" stroke={alloy} stroke-width="1.5" />
	<path d="M-180 -62h41l22 -15h29M130 57h-36l-27 -17" stroke={alloy} stroke-width="1.3" />
	<g transform="translate(0 11)" stroke={ink} stroke-width="1" stroke-linejoin="round">
		<path d="M-121 13L6 -43L123 14L-5 75Z" fill="#060a0e" opacity=".5" stroke="none" />
		{@render block(-59, -60, 0, 124, 120, 7, alloy, shade, ink)}
		{@render block(-61, -61, 7, 122, 122, 3, alloy, white, shade)}
		{@render unlit(-51, -51, 10, 102, 102, shade)}
		{@render unlit(-59, -61, 10, 37, 8, signal)}
		{@render unlit(39, 53, 10, 20, 8, signal)}
		{@render unlit(36, -58, 10, 18, 3, ink)}
		{#if station === 'home'}
			{@render block(-42, -40, 10, 60, 68, 31)}
			{@render block(-44, -42, 41, 64, 72, 5, white, ink, shade)}
			{@render block(-40, -39, 46, 57, 65, 6, white, alloy, ink)}
			<g transform="translate(-7 -58)">
				<ellipse rx="39" ry="17" fill={ink} />
				<path d="M-36 0a36 38 0 0 1 72 0Q0 25-36 0" fill={white} />
				<path d="M-5-37Q18-8 9 10L27 5Q29-23-5-37" fill={alloy} />
				<path d="M-10-37Q13-13 2 12L14 10Q19-15-10-37" fill={ink} />
				<path d="M-37 0Q0 23 37 0" stroke={signal} stroke-width="4" />
			</g>
			{@render block(19, 5, 10, 28, 34, 26, signal, white, shade)}
			{@render block(36, -36, 10, 6, 7, 86, white, white, ink)}
			{@render block(28, -38, 76, 24, 7, 6, signal, signal, ink)}
			{@render block(32, -37, 104, 15, 7, 5)}
		{:else if station === 'projects'}
			{#each [0, 1, 2] as i}
				{@render block(-48 + i * 33, -35, 10, 27, 79, 6, alloy, white, ink)}
				{#each Array(3 - i) as _, j}
					{@render block(
						-48 + i * 33,
						-34 + j * 26,
						16,
						27,
						22,
						(3 - i) * 17,
						i === 1 && j === 0 ? signal : white,
						alloy,
						shade,
					)}
					{@render unlit(-44 + i * 33, -29 + j * 26, 16 + (3 - i) * 17, 17, 3, ink)}
				{/each}
			{/each}
			<path d="M-96-70l47-23 29 14" stroke={signal} stroke-width="2" />
		{:else if station === 'calendar'}
			{#each [0, 1, 2] as i}
				{@render block(-48, -44, 11 + 6 * i, 96, 88, 5)}
			{/each}
			{@render block(-48, -44, 28, 96, 19, 10, signal, ink, shade)}
			{#each [-38, -18, 2, 22] as x}
				{@render block(x, -40, 38, 5, 11, 14, white, alloy, ink)}
			{/each}
			{#each [0, 1, 2] as j}
				{#each [0, 1, 2, 3] as i}
					{@render block(
						-39 + i * 21,
						-21 + j * 21,
						28,
						16,
						16,
						i === 2 && j === 1 ? 22 : 3,
						i === 2 && j === 1 ? signal : alloy,
						white,
						shade,
					)}
				{/each}
			{/each}
		{:else if station === 'notes'}
			{@render block(-42, -53, 10, 83, 103, 7, ink)}
			{#each [0, 1, 2] as i}
				{@render block(-42, -53, 17 + i * 5, 83, 103, 4)}
			{/each}
			{@render unlit(-35, -43, 31, 45, 7, ink)}
			{@render unlit(-37, -18, 31, 59, 9, signal)}
			{#each [0, 1, 2, 3, 4, 5] as i}
				{@render unlit(-35, -25 + i * 11, 31, i % 3 === 2 ? 39 : 62, 2.4, ink)}
			{/each}
			{@render block(34, -53, 31, 8, 77, 8, signal, ink, shade)}
			{@render block(34, 24, 31, 8, 8, 8, ink, alloy, shade)}
		{:else if station === 'compass'}
			{@render block(-25, -25, 10, 50, 50, 8, ink)}
			<g transform="translate(0 -57)" stroke={white} stroke-width="2">
				<circle r="45" fill="#1e303b" />
				<circle r="39" stroke={alloy} stroke-width="1.2" />
				<ellipse rx="20" ry="45" transform="rotate(22)" />
				<ellipse rx="45" ry="15" transform="rotate(22)" />
				<ellipse rx="63" ry="22" transform="rotate(-32)" stroke={signal} stroke-width="4" />
				<path d="M-23 55L22-55" stroke-width="4" />
				<circle r="6" cx="45" cy="-38" fill={signal} stroke={ink} />
			</g>
		{:else if station === 'ai'}
			{#each [-34, 10, 43] as x, i}
				<g
					transform={'translate(' +
						x +
						' ' +
						(i === 1 ? -31 : -5) +
						') scale(' +
						(i === 1 ? 1.26 : 0.73) +
						')'}
				>
					<path d="M-27 4L-6 -23H6L27 4L0 18Z" fill={alloy} />
					<path d="M-6-37H7V0H-6Z" fill={white} />
					<path d="M-8 -18H10V-13H-8Z" fill={signal} />
					<g transform="translate(0 -42) rotate(-23)">
						<path d="M-38 0C-34 41 34 41 38 0" fill={alloy} />
						<ellipse rx="38" ry="9" fill={white} />
						<path d="M-31 0L0-27L31 0M0 0V-29" stroke-width="2" />
						<circle cy="-27" r="4.5" fill={signal} />
					</g>
				</g>
			{/each}
		{:else if station === 'drive'}
			{#each [0, 1, 2] as i}
				{@render block(-44, -42, 12 + 23 * i, 88, 84, 20, white, alloy, ink)}
				{@render block(-41, 40, 17 + 23 * i, 80, 5, 9, shade, ink, shade)}
				{@render block(20, 41, 17 + 23 * i, 15, 5, 9, signal, signal, shade)}
			{/each}
			{@render unlit(-33, -28, 78, 33, 20, ink)}
			{@render unlit(-30, -25, 78, 12, 14, signal)}
		{:else}
			{#each [[-25, -18, 39], [35, -43, 22], [38, 6, 26]] as gear, i}
				<g transform={'translate(' + gear[0] + ' ' + gear[1] + ') scale(1 .69)'}>
					<circle cy="10" r={gear[2]} fill={ink} />
					<circle
						r={gear[2]}
						fill={i === 0 ? signal : white}
						stroke={i === 0 ? signal : white}
						stroke-width="12"
						stroke-dasharray="9 10"
					/>
					<circle r={gear[2] * 0.74} stroke={shade} />
					<circle r={gear[2] * 0.41} fill={ink} />
					<circle r={gear[2] * 0.24} fill={white} />
				</g>
			{/each}
		{/if}
	</g>
</svg>

<style>
	.cutaway {
		display: block;
		width: 100%;
		height: auto;
		overflow: visible;
	}
</style>
