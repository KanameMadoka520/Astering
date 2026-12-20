<script lang="ts" setup>
import {shallowRef, watch} from 'vue'

const props = defineProps<{level: () => number, active: boolean}>()
// Sample only the current level. A stable loud or silent input still moves
// through the short trail without invalidating the entire conversation.
const rest: number[] = Array(9).fill(0)
const bars = shallowRef(rest)
function sample() {
	if (document.hidden) return
	const energy = props.level()
	const level = Number.isFinite(energy) ? Math.min(1, Math.max(0, energy)) : 0
	if (bars.value.every(value => value === level)) return
	bars.value = [level, ...bars.value.slice(0, 8)]
}
watch(() => props.active, (active, _, cleanup) => {
	bars.value = rest
	if (!active) return
	sample()
	const timer = setInterval(sample, 80)
	cleanup(() => clearInterval(timer))
}, {immediate: true})
const weights = [.95, .7, .97, .55, .81, .59, .7, .48, .32]
</script>

<template>
	<span
		class="voice-wave"
		data-voice-wave
		:data-active="active"
		:data-level="Math.round(bars[0] * 100)"
		aria-hidden="true"
	>
		<i
			v-for="(distance, index) in [8, 7, 6, 5, 4, 3, 2, 1, 0, 1, 2, 3, 4, 5, 6, 7, 8]"
			:key="index"
			:style="{transform: 'scaleY(' + (.11 + bars[distance] * weights[distance] * .89) + ')'}"
		/>
	</span>
</template>

<style lang="scss" scoped>
.voice-wave {
	display: inline-flex;
	flex: none;
	align-items: center;
	gap: .125em;
	block-size: 1.9em;
	color: var(--wave-color, var(--accent-text));

	i {
		inline-size: .18em;
		min-inline-size: 2px;
		block-size: 100%;
		background: currentcolor;
		border-radius: 2em;
		transition: transform 110ms cubic-bezier(.15, .65, .25, 1);
	}

	i:nth-child(-n + 6) {
		color: color-mix(in srgb, currentcolor 44%, #28d5cd);
	}

	i:nth-last-child(-n + 6) {
		color: color-mix(in srgb, currentcolor 52%, #8c81ff);
	}

	@media (prefers-reduced-motion: reduce) {
		i {
			transition: none;
		}
	}
}
</style>
