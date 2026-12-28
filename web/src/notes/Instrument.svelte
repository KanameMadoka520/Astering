<script lang="ts">
	import type { Context } from './model'
	import type { Detail } from '../terrain/types'
	let {
		lang,
		samples,
		elapsedSeconds,
		peak,
		saved,
		detail,
		moving,
	}: Pick<Context, 'lang'> & {
		samples: number[]
		elapsedSeconds: number
		peak: number
		saved: number
		detail: Detail | 'static'
		moving: boolean
	} = $props()
	const uid = $props.id()
	const hub = uid + '-hub'
	const shell = uid + '-shell'
	const perforation = uid + '-punch'
	let history = $derived(samples.slice(-40))
	// One 100 ms PCM frame advances the paper by 5 units. Both 25-unit
	// capstans rotate the matching arc length. No wall-clock animation.
	let arc = $derived(detail === 'fine' || detail === 'standard' ? elapsedSeconds * 50 : 0)
	let degrees = $derived((-arc / 25) * (180 / Math.PI))
	let level = $derived(peak ? Math.min(0, 20 * Math.log10(peak)) : null)
	let reading = $derived((level === null ? '—' : level.toFixed(1)) + ' dBFS')
</script>

<figure class={{ moving }}>
	<svg viewBox="0 0 360 95" aria-hidden="true">
		<defs>
			<linearGradient id={hub} x1="0%" y1="0%" x2="95%" y2="100%">
				<stop stop-color="#fff" /><stop offset=".43" stop-color="#b3b7be" />
				<stop offset=".48" stop-color="#f2f2ef" /><stop offset="1" stop-color="#777e89" />
			</linearGradient>
			<linearGradient id={shell} x1="0%" y1="0%" x2="0%" y2="100%">
				<stop stop-color="#666e77" /><stop offset=".065" stop-color="#383e46" />
				<stop offset=".72" stop-color="#191c22" /><stop offset="1" stop-color="#333942" />
			</linearGradient>
			<pattern id={perforation} height="4" width="10" patternUnits="userSpaceOnUse" x={-arc % 10}>
				<rect x="2" width="5" height="3" rx=".8" fill="#121720" />
			</pattern>
		</defs>
		<path
			d="M1 6 6 1H354L359 6V89L354 94H6L1 89Z"
			fill={'url(#' + shell + ')'}
			stroke="#6b7074"
			stroke-width=".8"
		/>
		<path
			d="M63 14H297A33 33 0 0 1 297 80H63A33 33 0 0 1 63 14"
			fill="#13171b"
			stroke="#82868a"
			stroke-width=".7"
		/>
		<path d="M66 7H294M66 88H294" stroke="#82868a" stroke-width=".6" opacity=".6" />
		<path
			d="M63 22H297A25 25 0 0 1 297 72H63A25 25 0 0 1 63 22"
			fill="none"
			stroke="#f7cf4d"
			stroke-width="1.1"
		/>
		{#each [63, 297] as x}
			<g transform={'translate(' + x + ' 47)'}>
				<circle r="24" fill="#090c11" stroke="#71767b" />
				<circle r="22.5" stroke-dasharray=".8 3.62" stroke="#646a70" stroke-width="2.8" fill="none" />
				<circle r="17" fill={'url(#' + hub + ')'} stroke="#e2decc" stroke-width=".6" />
				<g class="rotor" style:transform={'rotate(' + degrees + 'deg)'}>
					{#each [0, 90, 180, 270] as n}
						<g transform={'rotate(' + n + ')'}>
							<rect x="-3.3" y="-14.7" width="6.6" height="6.5" rx="1.5" fill="#212732" />
							<path d="M-3 -23.6H3V-19H-3Z" fill={n === 0 ? '#ffe21f' : '#7b828b'} />
						</g>
					{/each}
					<circle r="6.2" fill="#525960" stroke="#11161a" />
					<circle r="4.8" fill={'url(#' + hub + ')'} />
					<path d="M-3.1 0H3.1" stroke="#1a1e22" stroke-width="1.4" />
				</g>
			</g>
		{/each}
		<rect x="75" y="12" width="210" height="18" fill="#f3f0e2" rx="1" />
		<rect x="75" y="13" width="210" height="4" fill={'url(#' + perforation + ')'} />
		<rect x="75" y="25" width="210" height="4" fill={'url(#' + perforation + ')'} />
		<rect x="77" y="29" width="206" height="36" rx="2" fill="#fffae9" />
		<path d="M78 47H282M78 40H282M78 54H282" stroke="#e6decb" stroke-width=".8" />
		<path d="M80 32H280M80 62H280" stroke="#7b7f81" stroke-width="2" stroke-dasharray=".5 4.5" />
		{#each history as sample, i}
			<path
				d={'M' + (277.5 - (history.length - 1 - i) * 5) + ' ' + (47 - sample * 12) + 'v' + 24 * sample}
				stroke="#1d2730"
				stroke-width="2.8"
			/>
		{/each}
		<path d="M278 30V65" stroke="#df3c13" stroke-width="1.2" />
		<path d="M273 61H283L278 56Z" fill="#df3c13" />
		<path d="M95 69H265L269 74H91Z" fill="#2a2e33" stroke="#808486" stroke-width=".7" />
		<rect x="111" y="68" width="138" height="7" fill="#090d12" />
		{#if detail === 'fine' || detail === 'standard'}
			{#each Array(32) as _, i}
				<rect
					x={115 + i * 4.1}
					y="69.5"
					width="2.5"
					height="4"
					fill={level !== null && (level + 64) / 2 > i ? (i > 29 ? '#fa5b2b' : '#f9e731') : '#434954'}
				/>
			{/each}
		{:else}
			<rect x="114" y="69.5" width="132" height="4" fill="#434954" />
			{#if detail === 'eco' && level !== null}
				<rect x="114" y="69.5" width={132 * Math.max(0, (level + 64) / 64)} height="4" fill="#f9e731" />
			{/if}
		{/if}
		{#each [10, 350] as x}
			{#each [10, 85] as y}
				<circle cx={x} cy={y} r="3.3" fill="#0f1215" stroke="#565d68" stroke-width="1.1" />
				<path d={'M' + (x - 1.6) + ' ' + (y + 1.6) + 'l3.2 -3.2'} stroke="#a8acb2" stroke-width=".7" />
			{/each}
		{/each}
		<text x="20" y="76" font-size="8" font-weight="800" transform="rotate(-90 20 76)" fill="#d9dce2">
			A / PCM
		</text>
		<text x="345" y="28" font-size="7" font-weight="700" transform="rotate(90 345 28)" fill="#ffed2e">
			× {saved}
		</text>
		<path d="M88 8H272" stroke="#131519" stroke-dasharray="2 2" stroke-width="1.8" />
	</svg>
	<figcaption class="digits">
		<span>{lang === 'zh-CN' ? '输入峰值' : 'Input peak'} · {reading}</span>
		<span>{lang === 'zh-CN' ? '原始分段' : 'Segments'} · {saved}</span>
	</figcaption>
</figure>

<style>
	figure {
		margin: 0 auto;
		width: min(100%, 32rem);
	}
	svg {
		display: block;
		width: 100%;
		height: auto;
	}
	figcaption {
		display: flex;
		justify-content: space-between;
		font-size: 0.73rem;
		line-height: 1.75;
		gap: 6px;
		flex-wrap: wrap;
	}
	.rotor {
		transform-origin: 0 0;
	}
	.moving .rotor {
		transition: transform 90ms linear;
	}
	@media (prefers-reduced-motion: reduce) {
		.rotor {
			transition: none;
			transform: none !important;
		}
	}
</style>
