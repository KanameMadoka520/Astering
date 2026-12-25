<script setup lang="ts">
import {computed, ref, watch} from 'vue'
import {useI18n} from 'vue-i18n'
import VoiceSettingsGroup from './VoiceSettingsGroup.vue'

import type {useVoiceTraces} from '@/composables/navigation/useVoiceTraces'
import type {VoiceTrace} from '@/helpers/navigation/trace'

const props = defineProps<{buffer: ReturnType<typeof useVoiceTraces>['buffer']}>()
const {t} = useI18n({useScope: 'global'})
const rows = computed(() => props.buffer.rows.value)
const clear = () => props.buffer.clear()
const status = ref<'copied' | 'copyFailed'>()
const report = computed(() => JSON.stringify({format: 'astering-voice-1', attempts: rows.value}, null, 2))

function breakdown(row: VoiceTrace) {
	const stages = ['firstMs', 'pauseMs', 'asrMs', 'intentMs', 'resolveMs', 'routeMs'] as const
	return stages.map(key => ({key, value: row[key]})).filter(stage => stage.value !== undefined)
}

async function copy() {
	try {
		await navigator.clipboard.writeText(report.value)
		status.value = 'copied'
	} catch {
		status.value = 'copyFailed'
	}
}

watch(rows, () => { status.value = undefined })
</script>

<template>
	<VoiceSettingsGroup
		class="traces"
		data-navigation-diagnostics
		:title="t('voiceNav.trace.title')"
		:count="rows.length"
		:limit="12"
	>
		<template #icon>
			<Icon :icon="['far', 'clock']" />
		</template>
		<p>{{ t('voiceNav.trace.intro') }}</p>
		<p v-if="!rows.length">
			{{ t('voiceNav.trace.empty') }}
		</p>
		<template v-else>
			<div class="actions">
				<button
					type="button"
					data-navigation-trace-copy
					@click="copy"
				>
					<Icon icon="copy" />
					{{ t(status === 'copied' ? 'voiceNav.trace.copied' : 'voiceNav.trace.copy') }}
				</button>
				<button
					type="button"
					data-navigation-trace-clear
					@click="clear"
				>
					{{ t('voiceNav.trace.clear') }}
				</button>
			</div>
			<template v-if="status === 'copyFailed'">
				<p role="alert">
					{{ t('voiceNav.trace.copyFailed') }}
				</p>
				<textarea
					readonly
					:value="report"
					:aria-label="t('voiceNav.trace.title')"
					@focus="($event.target as HTMLTextAreaElement).select()"
				/>
			</template>
			<ol>
				<li
					v-for="(row, index) in rows"
					:key="index"
					data-navigation-trace
				>
					<div class="result">
						<strong>{{ t('voiceNav.trace.outcome.' + row.outcome) }}</strong>
						<span v-if="row.responseMs !== undefined">
							{{ t('voiceNav.trace.time.responseMs') }} {{ row.responseMs }} ms
						</span>
					</div>
					<p>
						{{ t('voiceNav.trace.source.' + row.source) }} · {{ t('voiceNav.trace.path.' + row.path) }}
						<span v-if="row.preview"> · {{ t('voiceNav.trace.preview') }}</span>
						<span v-if="row.choices"> · {{ t('voiceNav.trace.candidates', {count: row.choices}) }}</span>
					</p>
					<p v-if="row.reason">
						{{ t('voiceNav.trace.reason.' + row.reason) }}
					</p>
					<dl>
						<div
							v-for="stage in breakdown(row)"
							:key="stage.key"
						>
							<dt>{{ t('voiceNav.trace.time.' + stage.key) }}</dt>
							<dd>{{ stage.value }} ms</dd>
						</div>
					</dl>
				</li>
			</ol>
			<p>{{ t('voiceNav.trace.help') }}</p>
		</template>
	</VoiceSettingsGroup>
</template>

<style lang="scss" scoped>
.traces {
	font-variant-numeric: tabular-nums;

	.result, .actions, button {
		display: flex;
		align-items: center;
		gap: .5rem;
	}

	.actions, .result {
		flex-wrap: wrap;
		justify-content: space-between;
	}

	.actions {
		margin-block: .65rem;
	}

	p, small, dl {
		font-size: var(--text-xs);
		color: var(--text-secondary);
		line-height: 1.55;
		margin: 0;
	}

	button, textarea {
		font: inherit;
		color: var(--text-primary);
		background: var(--surface);
		border: 1px solid var(--border-default);
		border-radius: .75rem;
		padding: .4rem .65rem;
		min-block-size: 2.5rem;
	}

	button {
		cursor: pointer;

		&:hover {
			border-color: var(--primary);
		}
	}

	textarea {
		inline-size: 100%;
		min-block-size: 6rem;
	}

	ol {
		list-style: none;
		margin: 0;
		padding: 0;
		max-block-size: min(45dvh, 23rem);
		overflow-y: auto;
	}

	li {
		border-block-start: 1px solid var(--border-subtle);
		padding-block: .65rem;
	}

	dl {
		display: flex;
		flex-wrap: wrap;
		gap: .4rem .95rem;
		margin-block-start: .25rem;
	}

	dd {
		color: var(--text-primary);
		margin: 0;
	}
}
</style>
