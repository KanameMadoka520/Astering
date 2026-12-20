<script lang="ts" setup>
import {watch} from 'vue'
import {useTimeoutFn} from '@vueuse/core'

import BaseButton from '@/components/base/BaseButton.vue'
import {arrival} from '@/composables/navigation/launcher'

defineProps<{previous?: string}>()

// A single, replaceable status leaves room for actual operation errors.
const {start, stop} = useTimeoutFn(() => { arrival.value = undefined }, 4400, {immediate: false})
watch(arrival, value => value ? start() : stop())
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
			@pointerleave="start"
			@focusin="stop"
			@focusout="start"
		>
			<span>{{ arrival.message }}</span>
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
	min-block-size: 2.75rem;
	padding-inline: var(--space-4);
	gap: var(--space-3);
	border: 1px solid var(--border-subtle);
	border-radius: var(--radius-full);
	color: var(--text-primary);
	background: var(--surface-raised);
	box-shadow: var(--shadow-md);
	font-size: var(--text-sm);
	pointer-events: auto;

	a {
		color: var(--accent-text);
		font-weight: 600;
		min-block-size: 2.75rem;
		display: flex;
		align-items: center;
		white-space: nowrap;
	}
}
</style>
