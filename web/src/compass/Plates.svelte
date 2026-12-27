<script lang="ts">
	let { stamp }: { stamp: string } = $props()
	const stars =
		'M27 21v7m-3.5-3.5h7M125 71v5m-2.5-2.5h5M201 28v8m-4-4h8M258 72v4m-2-2h4M235 55v2m-1-1h2M58 84v5m-2.5-2.5h5M151 15v2m-1-1h2'
</script>

<!-- A single set of print plates per library, reused by reference. No per-card bitmap downloads. -->
<svg width="0" height="0" aria-hidden="true">
	<defs>
		<pattern
			id={stamp + '-dot'}
			patternUnits="userSpaceOnUse"
			width="3"
			height="3"
			patternTransform="rotate(-27)"
		>
			<circle cx="1" cy="1" r=".72" fill="currentColor" />
		</pattern>
		<pattern
			id={stamp + '-lines'}
			patternUnits="userSpaceOnUse"
			width="4"
			height="4"
			patternTransform="rotate(36)"
		>
			<path d="M1 0V4" stroke="currentColor" stroke-width="1.6" />
		</pattern>
		<g id={stamp + '-principle'}>
			<rect x="113" width="188" height="100" fill={'url(#' + stamp + '-dot)'} opacity=".55" />
			<path d="M0 49.5H300M112 0V100M36-1L181 101M44 101L177-2" stroke="currentColor" stroke-width=".58" />
			<g transform="translate(112 50)">
				<g fill="none" stroke="currentColor">
					<circle r="82" stroke-width="1.2" />
					<circle r="74" stroke-width="8" stroke-dasharray=".8 3.85" />
					<circle r="63" />
					<circle r="46" stroke-dasharray="2 2" />
					<circle r="35.5" stroke-width="2.4" />
				</g>
				<path d="M0-51 8-8 61 0 8 8 0 51-8 8-61 0-8-8Z" fill="var(--spot)" />
				<path d="M0-51V0H-61L-8-8Z M0 51V0H61L8 8Z" fill="#f3edda" />
				<circle r="4.3" fill="currentColor" />
			</g>
			<path d="M216 48H271M218 53H262M42 28H98L112 16" stroke="currentColor" fill="none" />
			<path d={stars} stroke="var(--spot)" />
		</g>
		<g id={stamp + '-vision'}>
			<circle cx="211" cy="49" r="44" fill="var(--spot)" />
			<circle cx="66" cy="27" r="17" fill={'url(#' + stamp + '-lines)'} />
			<path d="M42 27H98M66 3V51M16 48H291" stroke="currentColor" stroke-width=".5" />
			<path
				d="M0 119V74L24 71 59 59 74 61 106 48 129 51 171 30 200 44 227 38 257 48 300 43V119Z"
				fill="currentColor"
			/>
			<path
				d="M0 117V90L54 74 95 76 138 61 172 34 162 56 182 68 202 63 223 42 220 54 233 63 281 54 300 62V117Z"
				fill="var(--stock)"
			/>
			<path
				d="M0 108V74L43 59 97 82 140 74 166 75 188 63 214 66 242 54 258 72 301 62V108Z"
				fill={'url(#' + stamp + '-dot)'}
			/>
			<g stroke="currentColor" fill="none" stroke-width=".75">
				{#each Array(6) as _, i}
					<path
						transform={'translate(0 ' + 3 * i + ')'}
						d="M0 98L60 79 78 84 138 67 179 83 234 64 274 74 300 70"
					/>
				{/each}
			</g>
			<path d="M15 90L209-1" stroke="currentColor" stroke-dasharray="5 6" />
		</g>
		<g id={stamp + '-action'}>
			<path d="M0 84 64 100H0 M0 0H224L48 92 0 92Z" fill={'url(#' + stamp + '-lines)'} opacity=".46" />
			<path d="M0 92H77L156 50H213L303 4" stroke="currentColor" stroke-width="17" fill="none" />
			<path d="M0 92H77L156 50H213L303 4" stroke="var(--stock)" stroke-width="1" fill="none" />
			<path
				d="M21 109 111 59V12M302 50H233L189 75H0M199 55V115M76 92V-3"
				stroke="currentColor"
				stroke-width=".7"
				fill="none"
			/>
			<circle
				cx="206"
				cy="51"
				r="47"
				stroke="currentColor"
				stroke-dasharray="2 4.15"
				stroke-width="5"
				fill="none"
			/>
			<path d="M154 18L246 29 191 91 196 55Z" fill="var(--spot)" />
			<path d="M192 69 196 55 246 29Z" fill="var(--stock)" />
			<circle cx="76" cy="92" r="11" fill="var(--spot)" stroke="var(--stock)" stroke-width="2" />
			<path d={stars} stroke="currentColor" />
		</g>
		<g id={stamp + '-memory'}>
			<path d="M0 7H305M0 94H305" stroke="currentColor" stroke-width="5" stroke-dasharray="7 5" />
			<g transform="rotate(-14 152 51)">
				<path d="M-1 48H305" stroke="currentColor" stroke-dasharray="1 3" />
				{#each Array(5) as _, i}
					<circle cx={50 + 50 * i} cy="48" r="20" fill={'url(#' + stamp + '-dot)'} stroke="currentColor" />
				{/each}
				<path
					d="M50 28a20 20 0 0 1 0 40a14 20 0 0 0 0-40M100 28a20 20 0 0 1 0 40 M200 28a20 20 0 0 0 0 40 M250 28a20 20 0 0 0 0 40a14 20 0 0 1 0-40"
					fill="currentColor"
				/>
				<circle cx="150" cy="48" r="20" fill="var(--spot)" />
				<circle cx="150" cy="48" r="28" fill="none" stroke="currentColor" stroke-width=".7" />
			</g>
			<path d={stars} stroke="var(--spot)" />
		</g>
		<g id={stamp + '-note'}>
			<path d="M0 0H94V100H0Z" fill={'url(#' + stamp + '-dot)'} opacity=".66" />
			<circle cx="95" cy="50" r="34" fill="var(--spot)" />
			<g fill="none" stroke="currentColor">
				{#each Array(15) as _, i}
					<path
						d={'M0 ' +
							(7 + i * 4.8) +
							'C74 ' +
							(111 - i * 7) +
							',143 ' +
							(-63 + i * 12) +
							',219 ' +
							(33 + i * 3) +
							'T301 ' +
							(44 + i * 4)}
						stroke-width={i === 5 ? 2.8 : 0.94}
					/>
				{/each}
			</g>
			<path d="M23 18H277M23 77H277" stroke="currentColor" stroke-dasharray="4 5" />
			<path d="M205 89 258 4H268L210 88 199 98Z" fill="currentColor" />
			<path d="M207 88 259 7" stroke="var(--stock)" />
		</g>
	</defs>
</svg>

<style>
	svg {
		position: absolute;
		pointer-events: none;
	}
</style>
