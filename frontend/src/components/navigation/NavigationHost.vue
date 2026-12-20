<script setup lang="ts">
import {onMounted, onBeforeUnmount, shallowRef, ref, type Component} from 'vue'
import {useEventListener, useScrollLock} from '@vueuse/core'

import BaseButton from '@/components/base/BaseButton.vue'
import {panelOpen} from '@/composables/navigation/launcher'
import {useVisualViewport} from '@/composables/useVisualViewport'
import NavigationMark from './NavigationMark.vue'

defineProps<{previous?: string}>()
const dialog = ref<HTMLDialogElement>()
const body = shallowRef<Component>()
const failed = ref(false)
const {style} = useVisualViewport()
const locked = useScrollLock(document.documentElement)
let disposed = false

async function loadPanel() {
	failed.value = false
	try {
		const loaded = await import('./NavigationPanel.vue')
		if (!disposed) body.value = loaded.default
	} catch {
		failed.value = true
	}
}

function close() {
	panelOpen.value = false
}

onMounted(() => {
	dialog.value?.showModal()
	locked.value = true
	void loadPanel()
})

useEventListener(document, 'visibilitychange', () => {
	if (document.hidden) close()
})
useEventListener(window, 'pagehide', close)
onBeforeUnmount(() => {
	disposed = true
	locked.value = false
	dialog.value?.close()
})
</script>

<template>
	<Teleport to="body">
		<dialog
			ref="dialog"
			class="nav-host"
			data-navigation-panel
			:style="style"
			aria-labelledby="nav-title"
			@keydown.stop
			@cancel.prevent="close"
			@click.self="close"
		>
			<section class="nav-window">
				<header>
					<h2 id="nav-title">
						<NavigationMark />
						{{ $t('voiceNav.title') }}
					</h2>
					<BaseButton
						class="nav-close"
						data-navigation-close
						:aria-label="$t('voiceNav.close')"
						@click="close"
					>
						<Icon icon="times" />
					</BaseButton>
				</header>
				<component
					:is="body"
					v-if="body"
					:previous="previous"
				/>
				<div
					v-else
					class="nav-loading"
					role="status"
				>
					<template v-if="failed">
						<p>{{ $t('voiceNav.errors.load') }}</p>
						<BaseButton @click="loadPanel">
							{{ $t('voiceNav.retry') }}
						</BaseButton>
					</template>
					<template v-else>
						{{ $t('voiceNav.loading') }}
					</template>
				</div>
			</section>
		</dialog>
	</Teleport>
</template>

<style lang="scss" scoped>
.nav-host {
	position: fixed;
	inset: var(--visual-viewport-top) auto auto var(--visual-viewport-left);
	inline-size: var(--visual-viewport-width);
	block-size: var(--visual-viewport-height);
	max-inline-size: none;
	max-block-size: none;
	background: transparent;
	border: 0;
	margin: 0;
	padding: clamp(.5rem, 3vh, 2rem);
	color: var(--text-primary);

	&[open] {
		display: grid;
		place-items: center;
	}

	&::backdrop {
		background: var(--scrim);
	}

	@media screen and (width <= 600px) {
		&[open] {
			align-items: end;
		}

		padding: max(.5rem, env(safe-area-inset-top)) 0 0;
	}
}

.nav-window {
	inline-size: min(100%, 33.25rem);
	max-block-size: 100%;
	min-block-size: 0;
	overflow-y: auto;
	overscroll-behavior: contain;
	background: var(--surface-raised);
	border: 1px solid var(--border-subtle);
	border-radius: 1.5rem;
	box-shadow: var(--shadow-lg);
	animation: rise var(--motion-base) var(--ease-enter);

	@media screen and (width <= 600px) {
		inline-size: 100%;
		padding-block-end: env(safe-area-inset-bottom);
		border-radius: 1.5rem 1.5rem 0 0;
	}
}

header,
h2,
.nav-close {
	display: flex;
	align-items: center;
}

header {
	padding: var(--space-2) var(--space-3) 0 var(--space-5);
	justify-content: space-between;
}

h2 {
	font-size: var(--text-base);
	font-weight: 650;
	gap: var(--space-2);
	margin: 0;

	svg {
		color: var(--primary);
		inline-size: 1.3rem;
	}
}

.nav-close {
	justify-content: center;
	inline-size: 2.625rem;
	block-size: 2.625rem;
	color: var(--text-secondary);
	border-radius: var(--radius-full);

	&:hover {
		background: var(--surface-hover);
	}
}

.nav-loading {
	display: grid;
	place-items: center;
	align-content: center;
	min-block-size: 12rem;
	padding: var(--space-4);
	color: var(--text-secondary);
	gap: var(--space-3);

	button {
		color: var(--primary);
	}
}

@keyframes rise {
	from {
		opacity: 0;
		transform: translateY(12px);
	}
}
</style>
