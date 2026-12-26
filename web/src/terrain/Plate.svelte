<script module lang="ts">
	// A static ink plate. The same three anchor positions are used when loading or when WebGL is unavailable.
	const paths = Array.from({ length: 31 }, (_, i) => {
		const samples = Array.from({ length: 111 }, (_, x) => {
			const a = x * 0.1
			const crest = (p: number, k: number) => Math.exp(-((a - p) ** 2) * k)
			const rise = 40 * crest(2.1, 1.1) + 62 * crest(9.4, 0.82) - 68 * crest(5.4, 2)
			const undulation =
				Math.sin(a * 4 + i * 0.06) * 9 + Math.cos(a * 17 + i * 0.086) * 4 + Math.sin(a * 7 + i * 0.16) * 10
			return Math.round(i * 11 - rise + undulation)
		})
		return (
			'M0 ' +
			samples
				.join(' L')
				.split(' L')
				.map((y, i) => (i === 0 ? y : i * 9 + ' ' + y))
				.join('L')
		)
	})
	const route =
		'M-14 145 C82 145 38 205 170 205 H275 C370 205 351 277 487 277 H557 C649 277 646 195 762 195 H892 C950 195 953 139 995 140'
</script>

<svg viewBox="0 0 990 440" preserveAspectRatio="none" aria-hidden="true">
	<g fill="none" stroke="#647485">
		{#each paths as d, i}
			<path {d} opacity={i % 5 === 0 ? 0.37 : 0.22} stroke-width={i % 5 === 0 ? 1.3 : 0.92} />
		{/each}
	</g>
	<path d="M0 371 Q147 333 268 358 T475 357 T730 341 T997 367 V456H0Z" fill="var(--sea)" />
	<g fill="none" stroke="#171819">
		<path d={route} stroke-width="23" stroke-opacity=".09" transform="translate(0 11)" />
		<path d={route} stroke-width="15" />
		<path d={route} stroke-width="20" stroke-dasharray="1 9" />
		<path d={route} stroke="var(--accent)" stroke-width="4" />
		<path d="M202 158V206 M785 157V197M499 225V277" stroke-width="7" />
		<g stroke-width="2.5" fill="#fafbfb">
			<path d="M152 159H251V182H152z M169 120H209V160H169z M169 120a20 20 0 0 1 40 0zM218 135H239V159H218z" />
			<path d="M163 129h51v6h-51zM225 135V89M226 115L236 111" fill="#171819" />
			<path
				d="M429 222H554V235H429zM477 144H495V222H477zM512 174H523V222H512zM482 143V119M462 167H499M450 186H494"
			/>
			{#each [722, 780, 843] as x, i}<g
					transform={'translate(' + x + ' 135) scale(' + (i === 1 ? 1.2 : 0.67) + ')'}
				>
					<path d="M-5 0H5V25H-5z M-17 20H18V26H-17z" />
					<path d="M-39 -44Q-31 13 9 2Q24 -2 28 -12zM-22 -36l6 -14 15 24" />
					<path d="M-5 -3L-2 17" stroke="var(--accent)" stroke-width="5" />
				</g>{/each}
		</g>
	</g>
</svg>

<style>
	svg {
		position: absolute;
		inset: 0;
		width: 100%;
		height: 100%;
		pointer-events: none;
	}
</style>
