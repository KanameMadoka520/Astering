<script setup lang="ts">
import {onMounted, onBeforeUnmount, shallowRef, ref, watch, type Component} from 'vue'
import {useEventListener, useResizeObserver, useScrollLock} from '@vueuse/core'

import BaseButton from '@/components/base/BaseButton.vue'
import {panelOpen, condensed} from '@/composables/navigation/launcher'
import {provideVoiceCapabilities} from '@/composables/navigation/capabilities'
import {useVisualViewport} from '@/composables/useVisualViewport'
import NavigationMark from './NavigationMark.vue'

defineProps<{previous?: string}>()
const emit = defineEmits<{reserve: [height: number]}>()
provideVoiceCapabilities()
const dialog = ref<HTMLDialogElement>()
const frame = ref<HTMLElement>()
const body = shallowRef<Component>()
const failed = ref(false)
const {style} = useVisualViewport()
const locked = useScrollLock(document.documentElement)
let disposed = false

// Account for the safe area, text zoom, wrapping and collapsed captions. The
// teleported dock is independent of page layout, so this cannot resize itself.
useResizeObserver(frame, () => {
	const el = frame.value
	if (el && condensed.value) emit('reserve', el.offsetTop + el.offsetHeight)
})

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

function present() {
	const el = dialog.value
	if (!el || disposed) return
	// Native close/show resets focus. Keep a keyboard user's caret when
	// moving to the compact controls. Mobile explicitly blurs on submit.
	const input = el.querySelector<HTMLInputElement>('[data-navigation-input]:focus')
	if (el.open) el.close()
	if (condensed.value) el.show()
	else el.showModal()
	locked.value = !condensed.value
	input?.focus({preventScroll: true})
	if (frame.value) frame.value.scrollTop = 0
	if (!condensed.value) emit('reserve', 0)
}

onMounted(() => {
	present()
	void loadPanel()
})
watch(condensed, present, {flush: 'post'})

useEventListener(document, 'keydown', event => {
	if (!condensed.value || event.key !== 'Escape' || event.isComposing || event.defaultPrevented) return
	event.preventDefault()
	close()
}, {capture: true})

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
			:class="{'is-docked': condensed}"
			data-navigation-panel
			:style="style"
			aria-labelledby="nav-title"
			@keydown.stop
			@cancel.prevent="close"
			@click.self="close"
		>
			<section
				ref="frame"
				class="nav-window"
			>
				<header>
					<h2 id="nav-title">
						<NavigationMark />
						{{ $t('voiceNav.title') }}
					</h2>
					<BaseButton
						class="nav-close"
						autofocus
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
	z-index: 1151;
	box-sizing: border-box;
	inset: var(--visual-viewport-top) auto auto var(--visual-viewport-left);
	inline-size: var(--visual-viewport-width);
	block-size: var(--visual-viewport-height);
	max-inline-size: none;
	max-block-size: none;
	background: transparent;
	border: 0;
	margin: 0;
	padding: max(.625rem, env(safe-area-inset-top), 5vh) .75rem max(.625rem, env(safe-area-inset-bottom));
	color: var(--text-primary);

	&[open] {
		display: grid;
		place-items: start center;
		grid-template-rows: minmax(0, 1fr);
		grid-template-columns: minmax(0, 1fr);
	}

	&::backdrop {
		background: color-mix(in srgb, var(--scrim) 76%, transparent);
	}


	@media screen and (width <= 600px) {
		padding: max(.5rem, env(safe-area-inset-top)) .5rem max(.5rem, env(safe-area-inset-bottom));
	}

	&.is-docked {
		pointer-events: none;
		padding: max(.5rem, env(safe-area-inset-top)) .5rem .5rem;
	}
}

.nav-window {
	position: relative;
	box-sizing: border-box;
	inline-size: min(100%, 34rem);
	max-block-size: 100%;
	min-block-size: 0;
	overflow-y: auto;
	overscroll-behavior: contain;
	background:
		radial-gradient(ellipse at 82% -10%, color-mix(in srgb, #8ecffd 22%, transparent), transparent 49%),
		radial-gradient(ellipse at 2% 2%, color-mix(in srgb, #ae9dff 15%, transparent), transparent 45%),
		var(--surface-raised);
	border: 1px solid var(--border-subtle);
	border-radius: 1.5rem;
	box-shadow: 0 1px 3px #162b520d, 0 14px 60px #102e5d36, inset 0 1px #ffffff42;
	animation: rise var(--motion-base) var(--ease-enter);


	.is-docked & {
		pointer-events: auto;
		inline-size: min(100%, 31.5rem);
		max-block-size: min(100%, 23rem);
		border-radius: 1.625rem;
		box-shadow: 0 4px 11px #14366814, 0 9px 36px #19387029;
		background:
			radial-gradient(ellipse at 15% 0%, color-mix(in srgb, #70d7f0 18%, transparent), transparent 75%),
			var(--surface-raised);
	}

	.is-docked & header {
		position: absolute;
		inset: .35rem .4rem auto auto;
		z-index: 1;
		padding: 0;
	}

	.is-docked & h2 {
		position: absolute;
		inline-size: 1px;
		block-size: 1px;
		overflow: hidden;
		clip-path: inset(50%);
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
		transform: translateY(-8px) scale(.99);
	}
}
</style>
