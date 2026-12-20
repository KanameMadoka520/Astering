<script setup lang="ts">
import {onMounted, ref, watch} from 'vue'
import {useI18n} from 'vue-i18n'
import {useCopyToClipboard} from '@/composables/useCopyToClipboard'

const props = defineProps<{text: string}>()
const {t} = useI18n({useScope: 'global'})
const copy = useCopyToClipboard()
const transcript = ref<HTMLElement>()
let following = true

// Keep the newest phrase in view without pulling someone away from
// an earlier line they are checking or copying.
function trackScroll() {
	const el = transcript.value
	if (el) following = el.scrollHeight - el.scrollTop - el.clientHeight < 6
}

function showLatest() {
	const el = transcript.value
	if (following && el) el.scrollTop = el.scrollHeight
}

onMounted(showLatest)
watch(() => props.text, showLatest, {flush: 'post'})
</script>

<template>
	<section
		class="speech-preview"
		data-voice-preview
		:aria-label="t('aronaVoice.livePreview')"
	>
		<strong>{{ t('aronaVoice.livePreview') }}</strong>
		<button
			type="button"
			@click="copy(text)"
		>
			{{ t('aronaVoice.copyPreview') }}
		</button>
		<p
			ref="transcript"
			@scroll.passive="trackScroll"
		>
			{{ text }}
		</p>
		<small>{{ t('aronaVoice.interimHint') }}</small>
	</section>
</template>

<style scoped lang="scss">
.speech-preview {
	display: grid;
	grid-template-columns: minmax(0, 1fr) auto;
	align-items: center;
	gap: var(--space-1) var(--space-2);
	padding: var(--space-1) var(--space-3) var(--space-2);
	border: 1px solid var(--border-subtle);
	border-radius: var(--radius-md);
	background: var(--surface-sunken);
	color: var(--text-secondary);
	font-size: var(--text-sm);
	overflow-wrap: anywhere;

	p, small {
		grid-column: 1 / -1;
	}

	p {
		margin: 0;
		max-block-size: min(6lh, 16dvh);
		overflow: auto;
		overscroll-behavior: contain;
		white-space: pre-wrap;
		color: var(--text-primary);
		font-size: var(--text-md);
		line-height: var(--leading-normal);
	}

	small {
		font-size: var(--text-xs);
	}

	button {
		min-block-size: var(--control-height-sm);
		padding: var(--space-1) var(--space-2);
		color: var(--accent-text);
		background: transparent;
		border: 0;
		border-radius: var(--radius-sm);
		cursor: pointer;
		font: inherit;

		&:hover { background: var(--surface-hover); }
		&:focus-visible { @include focus-ring; }
	}

	@media (width <= 600px), (height <= 600px) {
		gap: 0 var(--space-1);

		p {
			max-block-size: min(3lh, 12dvh);
		}
	}
}
</style>
