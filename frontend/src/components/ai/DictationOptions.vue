<script setup lang="ts">
import {computed, reactive} from 'vue'
import {useI18n} from 'vue-i18n'
import type {useContinuousDictation} from '@/composables/voice/useContinuousDictation'

const props = defineProps<{
	controls: ReturnType<typeof useContinuousDictation>
	disabled: boolean
}>()
const emit = defineEmits<{start: []}>()
const {t} = useI18n({useScope: 'global'})
const controls = computed(() => reactive(props.controls))
</script>

<template>
	<div
		v-if="controls.supported && (controls.loading || controls.sources.length)"
		class="dictation-settings"
	>
		<label>
			<strong>{{ t('aronaVoice.dictation') }}</strong>
			<select
				v-model="controls.sourceID"
				:disabled="disabled || !controls.sources.length"
				:aria-label="t('aronaVoice.dictationSource')"
				data-dictation-source
			>
				<option
					v-if="!controls.choice"
					:value="controls.sourceID"
					disabled
				>{{ t(controls.loading ? 'voiceNav.loadingEngines' : 'voiceNav.chooseSpeech') }}</option>
				<option
					v-for="source in controls.sources"
					:key="source.id"
					:value="source.id"
				>{{ source.label }}</option>
			</select>
		</label>
		<p>{{ t('aronaVoice.dictationHint') }}</p>
		<p>{{ t('aronaVoice.privacyHint') }}</p>
		<button
			type="button"
			data-dictation-start
			:disabled="disabled || !controls.choice"
			@click="emit('start')"
		>
			<Icon icon="microphone" />
			{{ t('aronaVoice.startDictation') }}
		</button>
	</div>
</template>

<style lang="scss" scoped>
.dictation-settings {
	display: grid;
	grid-template-columns: minmax(0, 1fr);
	gap: .4rem;
	padding: .75rem;
	background: color-mix(in srgb, var(--primary) 6%, var(--white));
	border: 1px solid color-mix(in srgb, var(--primary) 18%, transparent);
	border-radius: .85rem;

	label {
		display: grid;
		grid-template-columns: minmax(0, 1fr);
		gap: .4rem;
		font-size: .9rem;
	}

	select,
	button {
		min-block-size: 2.6rem;
		border-radius: .65rem;
		inline-size: 100%;
		padding-inline: .5rem;
		font: inherit;
		cursor: pointer;

		&:disabled {
			opacity: .6;
			cursor: default;
		}

		&:focus-visible { @include focus-ring; }
	}

	select {
		background: var(--white);
		color: var(--grey-900);
		text-overflow: ellipsis;
		border: 1px solid var(--grey-300);
	}

	p {
		font-size: .775rem;
		line-height: 1.5;
		color: var(--text-secondary);
		margin: 0;
	}

	button {
		background: var(--primary);
		color: var(--white);
		display: flex;
		gap: .4rem;
		align-items: center;
		justify-content: center;
		border: 0;
		font-size: .9rem;
		font-weight: 600;
	}
}
</style>
