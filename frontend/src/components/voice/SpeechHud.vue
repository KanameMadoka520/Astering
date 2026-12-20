<script setup lang="ts">
import {computed} from 'vue'
import {useVisualViewport} from '@/composables/useVisualViewport'
import VoiceWave from './VoiceWave.vue'

const props = defineProps<{
	heading: string
	status: string
	level: () => number
	listening: boolean
	partial?: string
	elapsed: number
	cancelable?: boolean
	canStop: boolean
}>()
defineEmits<{stop: [], cancel: []}>()
const {style} = useVisualViewport()
const clock = computed(() => {
	const seconds = Math.max(0, Math.floor(props.elapsed))
	return Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0')
})
</script>

<template>
	<Teleport to="body">
		<div
			class="hud d-print-none"
			data-voice-hud
			:style="style"
		>
			<div class="speech-hud">
				<div class="hud-status">
					<VoiceWave
						:level="level"
						:active="listening"
					/>
					<div role="status">
						<strong>{{ heading }}</strong>
						<span>{{ status }}</span>
					</div>
					<time>{{ clock }}</time>
					<button
						v-if="canStop"
						type="button"
						class="hud-stop"
						:aria-label="$t('tcy.voice.stop')"
						:title="$t('tcy.voice.stop')"
						data-hud-stop
						@click="$emit('stop')"
					>
						<Icon icon="stop" />
					</button>
					<button
						v-if="cancelable"
						type="button"
						:aria-label="$t('tcy.voice.cancel')"
						:title="$t('tcy.voice.cancel')"
						data-hud-cancel
						@click="$emit('cancel')"
					>
						<Icon icon="times" />
					</button>
				</div>
				<p v-if="partial">
					{{ partial.slice(-96) }}
				</p>
			</div>
		</div>
	</Teleport>
</template>

<style scoped lang="scss">
.hud {
	position: fixed;
	z-index: 1150;
	inset: calc(var(--visual-viewport-top) + max(.5rem, env(safe-area-inset-top))) auto auto var(--visual-viewport-left);
	inline-size: var(--visual-viewport-width);
	display: flex;
	justify-content: center;
	pointer-events: none;
}

.speech-hud {
	--wave-color: #9dcaff;

	box-sizing: border-box;
	pointer-events: auto;
	color: #fcfdff;
	inline-size: min(25rem, 100% - 1rem);
	max-block-size: min(11rem, var(--visual-viewport-height) * .46);
	overflow: auto;
	background:
		radial-gradient(ellipse at 12% -25%, #3078af66, transparent 80%),
		linear-gradient(112deg, #102641, #171d3a 84%);
	border: 1px solid #ffffff47;
	border-radius: 1.5rem;
	box-shadow: 0 3px 8px #11245321, 0 10px 34px #16224c29, inset 0 1px #ffffff18;
	padding: .375rem;
	animation: dock-in var(--motion-base) var(--ease-enter);

	p {
		font-size: var(--text-sm);
		line-height: 1.46;
		margin: .25rem .75rem .4rem;
		overflow-wrap: anywhere;
		white-space: pre-line;
		overflow: hidden;
		display: -webkit-box;
		-webkit-box-orient: vertical;
		-webkit-line-clamp: 2;
	}
}

.hud-status {
	display: flex;
	align-items: center;
	gap: .5rem;
	padding-inline-start: .625rem;

	div {
		display: grid;
		gap: .1rem;
		min-inline-size: 0;
		flex: 1;
		font-size: var(--text-sm);
		line-height: 1.35;
	}

	div span, time {
		color: #bdd9fa;
		font-size: var(--text-xs);
		font-variant-numeric: tabular-nums;
	}

	button {
		display: grid;
		place-items: center;
		min-inline-size: 2.625rem;
		min-block-size: 2.625rem;
		padding: 0;
		flex: none;
		background: #ffffff0f;
		color: white;
		cursor: pointer;
		border: 0;
		border-radius: 50%;

		&.hud-stop {
			background: #edf6ff;
			color: #192645;
		}
	}

	@media (width < 380px) {
		gap: .25rem;
		padding-inline-start: .25rem;

		.voice-wave {
			font-size: .64rem;
		}
	}
}

@include daylight {
	.speech-hud {
		--wave-color: var(--accent-text);

		background:
			linear-gradient(112deg, #dcf4ff 0%, transparent 58%),
			var(--daylight-sheet);
		border-color: var(--border-default);
		box-shadow: var(--daylight-edge), var(--elevation-3);
		color: var(--text-primary);
	}

	.hud-status {
		div span, time {
			color: var(--text-secondary);
		}

		button {
			background: var(--surface-hover);
			color: var(--text-primary);
			transition: transform var(--motion-fast) var(--ease-standard);

			&.hud-stop {
				color: white;
				background: var(--daylight-trace);
			}

			&:active {
				transform: scale(.95);
			}
		}
	}
}

@keyframes dock-in {
	from {
		opacity: 0;
		transform: translateY(-.55rem) scale(.98);
	}
}
</style>
