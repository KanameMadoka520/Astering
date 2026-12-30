<script lang="ts">
	import { mealKinds } from './trends'
	import type { DaySummary } from './types'
	const id = $props.id()
	let { day }: { day?: DaySummary } = $props()
</script>

<svg viewBox="0 0 174 148" fill="none" aria-hidden="true" class="journal-plate">
	<defs>
		<pattern {id} width="3.2" height="3.2" patternUnits="userSpaceOnUse" patternTransform="rotate(32)">
			<path d="M.6 0v3.2" stroke="currentColor" stroke-width=".85" />
		</pattern>
	</defs>
	<g transform="rotate(-13 88 74)">
		<circle cx="92" cy="79" r="60" fill={'url(#' + id + ')'} opacity=".46" />
		<circle cx="87" cy="73" r="59" stroke="currentColor" stroke-width="1.5" fill="#fff9e9" />
		<circle cx="87" cy="73" r="47" stroke="#80452d" stroke-width=".75" fill="#ece7cf" />
		<circle cx="87" cy="73" r="44" stroke="#fcf9e9" stroke-width="2.5" />
		{#each mealKinds as kind, i}
			<circle
				cx="87"
				cy="73"
				r="53"
				pathLength="100"
				stroke-dasharray="22 78"
				stroke={day?.[kind] ? '#ca532e' : '#dfcebb'}
				stroke-width="4"
				transform={'rotate(' + (-85 + i * 90) + ' 87 73)'}
			/>
		{/each}
		<g stroke="#33583b" stroke-width="1.2" stroke-linecap="round" stroke-linejoin="round">
			<path d="M68 76Q44 77 48 59Q46 51 56 52Q56 42 65 45Q69 35 79 42Q77 57 68 76Z" fill="#93b96d" />
			<path d="M74 63Q81 29 102 37Q100 43 109 45Q99 64 74 63Z" fill="#587c4d" />
			<path d="M83 64Q65 50 80 37Q96 51 83 64Z" fill="#b9ce7a" />
			<path d="M71 75 58 51m7 13-11-3m9-2 2-9m18 13-2-19m8 10 11-10" />
			<path d="M59 85Q73 78 90 91L75 106Q68 114 60 102Q50 102 54 94Q49 87 59 85Z" fill="#86a55d" />
			<path d="m88 89-29 8m12-3-7-5m13 4-9 10" />
		</g>
		<g stroke="#983f28" stroke-width="1.2">
			<circle cx="112" cy="56" r="10.8" fill="#ee7047" />
			<circle cx="119" cy="78" r="11.5" fill="#e25531" />
			<circle cx="101" cy="95" r="13" fill="#ff8153" />
			<path
				d="M96 99q0-9 11-10m-9 11q6 4 9-5m10-21q-4 3-3 7m-6-27q0-3 5-3"
				stroke="#ffe0a2"
				stroke-width="2"
			/>
		</g>
		<path
			d="M61 75Q55 59 71 57Q83 48 93 58C106 56 115 74 101 82Q101 101 80 95Q60 98 61 75Z"
			fill="#fffef6"
			stroke="#9e6845"
			stroke-width="1.4"
		/>
		<circle cx="82" cy="75" r="12" fill="#ffbd36" stroke="#a8642a" stroke-width="1.3" />
		<path d="M76 72q2-6 8-4" stroke="#fff4ba" stroke-width="3" stroke-linecap="round" />
		<g stroke="#a05a37" stroke-linecap="round">
			<path d="M140 112 89 138m56-20-54 21" stroke-width="3.8" />
			<path d="m147 108 12-6m-7 13 13-5" stroke-width="5" />
		</g>
	</g>
	<path
		d="M8 73H22M15 66v14M140 21h14m-7-7v14M130 131h31"
		stroke="currentColor"
		stroke-width=".8"
		opacity=".8"
	/>
</svg>
