<script setup lang="ts">
import BaseButton from '@/components/base/BaseButton.vue'
import {openNavigation} from '@/composables/navigation/launcher'
import NavigationMark from './NavigationMark.vue'

defineProps<{placement: 'home' | 'header' | 'assistant'}>()
</script>

<template>
	<BaseButton
		class="command-trigger d-print-none"
		:class="'is-on-' + placement"
		:data-navigation-trigger="placement"
		:aria-label="$t('voiceNav.title')"
		:title="$t('voiceNav.shortcut')"
		aria-haspopup="dialog"
		aria-keyshortcuts="Alt+J"
		@click="openNavigation"
	>
		<NavigationMark />
		<span>{{ $t('voiceNav.title') }}</span>
	</BaseButton>
</template>

<style lang="scss" scoped>
.command-trigger {
	display: inline-flex;
	align-items: center;
	justify-content: center;
	gap: var(--space-1);
	flex: none;
	color: color-mix(in srgb, var(--primary) 75%, var(--text-primary));
	border-radius: var(--radius-md);
	font-size: var(--text-sm);
	font-weight: 600;
	min-inline-size: var(--navbar-button-size, 2.5rem);
	min-block-size: var(--navbar-button-size, 2.5rem);
	transition:
		background-color var(--motion-fast),
		transform var(--motion-fast);

	svg {
		inline-size: 1.25rem;
		block-size: 1.25rem;
	}

	&.is-on-home {
		padding-inline: var(--space-3);
		background: var(--surface);
		border: 1px solid var(--border-default);
		box-shadow: var(--shadow-xs);
		border-radius: var(--radius-full);
	}

	&.is-on-header {
		padding-inline: var(--space-1);

		@media screen and (width >= 1024px) {
			padding-inline: var(--space-3);
			background: var(--surface-selected);
		}

		@media screen and (width < 1024px) {
			span {
				display: none;
			}
		}
	}

	&.is-on-assistant {
		span {
			display: none;
		}

		@media screen and (width > 768px) {
			display: none;
		}
	}

	&:hover {
		background: var(--surface-selected-strong);
	}

	&:active {
		transform: scale(.96);
	}
}

@include daylight {
	.command-trigger.is-on-header {
		border-radius: var(--radius-full);

		@media screen and (width >= 1024px) {
			background: linear-gradient(115deg, #e1f4ff 8%, #e5eaff 90%);
			box-shadow: inset 0 0 0 1px var(--surface-selected);
			color: var(--accent-text);

			&:hover {
				background: var(--surface-selected-strong);
			}
		}
	}
}
</style>
