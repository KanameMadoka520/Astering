<script lang="ts" setup>
import {watch} from 'vue'
import {useTimeoutFn} from '@vueuse/core'

import BaseButton from '@/components/base/BaseButton.vue'
import {arrival, narration} from '@/composables/navigation/launcher'
import {readingOwner, stopReading} from '@/composables/voice/readAloud'

defineProps<{previous?: string}>()

// A single, replaceable status leaves room for actual operation errors.
const {start, stop} = useTimeoutFn(() => { arrival.value = undefined }, 4400, {immediate: false})
function resume() {
	if (arrival.value && readingOwner.value !== narration) start()
	else stop()
}
watch([arrival, readingOwner], resume)
</script>

<template>
	<div
		class="arrival d-print-none"
		role="status"
		aria-atomic="true"
	>
		<div
			v-if="arrival"
			class="arrival-message"
			@pointerenter="stop"
			@pointerleave="resume"
			@focusin="stop"
			@focusout="resume"
		>
			<div class="arrival-copy">
				<small v-if="arrival.raw">{{ arrival.raw }}</small>
				<span>{{ arrival.message }}</span>
				<small v-if="arrival.muted">{{ $t('voiceNav.unavailable') }}</small>
			</div>
			<BaseButton
				v-if="readingOwner === narration"
				:aria-label="$t('voiceNav.stopReading')"
				:title="$t('voiceNav.stopReading')"
				@click="stopReading(narration)"
			>
				<Icon icon="stop" />
			</BaseButton>
			<BaseButton
				v-if="previous && arrival.canReturn"
				:to="previous"
				data-navigation-return
			>
				{{ $t('voiceNav.return') }}
			</BaseButton>
		</div>
	</div>
</template>

<style scoped lang="scss">
.arrival {
	position: fixed;
	z-index: 45;
	inset-inline: var(--space-4);
	inset-block-end: calc(env(safe-area-inset-bottom) + var(--space-4));
	display: flex;
	justify-content: center;
	pointer-events: none;

	@media screen and (width < 768px) {
		inset-block-end: calc(env(safe-area-inset-bottom) + 4.5rem);
	}
}

.arrival-message {
	display: flex;
	align-items: center;
	max-inline-size: min(100%, 33rem);
	box-sizing: border-box;
	padding-block: .5rem;
	min-block-size: 2.75rem;
	padding-inline: var(--space-4);
	gap: var(--space-3);
	border: 1px solid var(--border-subtle);
	border-radius: 1.125rem;
	color: var(--text-primary);
	background: var(--surface-raised);
	box-shadow: var(--shadow-md);
	font-size: var(--text-sm);
	pointer-events: auto;

	a, button {
		color: var(--accent-text);
		font-weight: 600;
		min-block-size: 2.75rem;
		min-inline-size: 2.5rem;
		justify-content: center;
		display: flex;
		align-items: center;
		white-space: nowrap;
	}
}

.arrival-copy {
	min-inline-size: 0;
	display: grid;
	gap: .125rem;
	line-height: 1.45;
	overflow-wrap: anywhere;

	small {
		color: var(--text-secondary);
		font-size: var(--text-xs);
	}

	small:first-child {
		text-overflow: ellipsis;
		white-space: nowrap;
		overflow: hidden;
	}
}
</style>
