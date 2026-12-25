<script setup lang="ts">
import {nextTick} from 'vue'

defineProps<{title: string, count: number, limit: number}>()
const emit = defineEmits<{expand: []}>()

async function toggle(event: Event) {
	const group = event.currentTarget as HTMLDetailsElement
	if (!group.open) return
	emit('expand')
	await nextTick()
	if (group.open && group.isConnected) group.scrollIntoView({block: 'start', behavior: 'instant'})
}
</script>

<template>
	<details
		class="control-group"
		@toggle="toggle"
	>
		<summary>
			<slot name="icon" />
			<span>{{ title }}</span>
			<small v-if="count">{{ count }} / {{ limit }}</small>
			<Icon icon="chevron-down" />
		</summary>
		<slot />
	</details>
</template>

<style lang="scss" scoped>
.control-group {
	min-inline-size: 0;
	border-radius: 1.125rem;
	padding-inline: .9rem;
	background: color-mix(in srgb, var(--surface-selected) 42%, var(--surface));
	font-size: var(--text-sm);
	scroll-margin-block-start: .5rem;

	&[open] {
		padding-block-end: .9rem;
	}

	summary {
		display: flex;
		align-items: center;
		gap: .5rem;
		padding-block: .9rem;
		cursor: pointer;
		font-weight: 650;
		list-style: none;

		&::-webkit-details-marker {
			display: none;
		}

		span {
			flex: 1;
			overflow-wrap: anywhere;
		}

		small {
			color: var(--text-secondary);
			font-size: var(--text-xs);
			font-variant-numeric: tabular-nums;
		}
	}

	&[open] summary > :last-child {
		transform: rotate(180deg);
	}
}
</style>
