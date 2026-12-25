<script lang="ts" setup>
import {computed, nextTick, reactive, ref, watch} from 'vue'
import {useI18n} from 'vue-i18n'
import BaseButton from '@/components/base/BaseButton.vue'
import type {useCommandInput} from '@/composables/navigation/useCommandInput'
import type {VoiceAliases as ShortcutBook} from '@/composables/navigation/useVoiceAliases'
import VoiceAliases from './VoiceAliases.vue'

const props = defineProps<{
	speech: ReturnType<typeof useCommandInput>
	aliases: ShortcutBook
	issue?: string
}>()
const {t} = useI18n({useScope: 'global'})
const prefs = computed(() => reactive(props.speech))
const settings = ref<HTMLDetailsElement>()
const selectedSpeech = computed(() => prefs.value.speechID || prefs.value.defaultSpeech || '')
const activeSource = computed(() => {
	if (!prefs.value.enabled) return t('voiceNav.noMic')
	return prefs.value.source === 'personal' ? prefs.value.personalModel?.name || t('voiceNav.personal') : t('voiceNav.local')
})
watch(() => prefs.value.showSettings, async open => {
	if (open) {
		await nextTick()
		const summary = settings.value?.querySelector('summary')
		summary?.focus({preventScroll: true})
		summary?.scrollIntoView({block: 'start', behavior: 'instant'})
	}
}, {immediate: true})
watch(() => props.issue, issue => {
	if (issue === 'profile' || issue === 'sourceChanged') prefs.value.showSettings = true
})
</script>

<template>
	<details
		ref="settings"
		:open="prefs.showSettings"
		class="nav-prefs"
		data-navigation-options
		@toggle="prefs.showSettings = ($event.target as HTMLDetailsElement).open"
	>
		<summary>
			<Icon icon="sliders" />
			<span>{{ t('voiceNav.openOptions') }}</span>
			<small v-if="!prefs.loading">{{ activeSource }}</small>
			<Icon icon="chevron-down" />
		</summary>
		<div
			v-if="prefs.showSettings"
			class="nav-prefs-body"
		>
			<section>
				<h4>{{ t('voiceNav.source') }}</h4>
				<label
					v-if="prefs.local && (prefs.personal || prefs.source === 'personal') && prefs.supported"
					class="nav-source"
				>
					{{ t('voiceNav.engine') }}
					<select
						v-model="prefs.source"
						data-navigation-source
					>
						<option value="local">{{ t('voiceNav.local') }}</option>
						<option value="personal">{{ t('voiceNav.personal') }}</option>
					</select>
				</label>
				<template v-if="prefs.source === 'local' && prefs.local">
					<label
						v-if="prefs.alternate || prefs.siteEngine === 'clear'"
						class="nav-source"
					>
						{{ t('voiceNav.model') }}
						<select
							v-model="prefs.siteEngine"
							data-navigation-engine
						>
							<option value="balanced">{{ t('voiceNav.balanced') }}</option>
							<option
								value="clear"
								:disabled="!prefs.alternate"
							>{{ t('voiceNav.clearModel') }}</option>
						</select>
					</label>
					<p v-if="prefs.alternate">
						{{ t('voiceNav.' + prefs.siteEngine + 'Help') }}
					</p>
					<p>{{ t('voiceNav.localHelp') }}</p>
				</template>
				<template v-else-if="prefs.personal && prefs.supported">
					<label
						v-if="prefs.hasOptions"
						class="nav-source"
					>
						{{ t('voiceNav.model') }}
						<select
							:value="selectedSpeech"
							data-navigation-speech
							@change="prefs.speechID = ($event.target as HTMLSelectElement).value"
						>
							<option
								v-if="!prefs.personalModel"
								:value="selectedSpeech"
								disabled
							>{{ t('voiceNav.chooseSpeech') }}</option>
							<option
								v-for="model in prefs.connections"
								:key="model.id"
								:value="model.id"
							>{{ model.name }} · {{ model.model }}{{ model.shared_by
								? ' · ' + t('aiSharing.by', {username: model.shared_by}) : '' }}</option>
						</select>
					</label>
					<p>{{ t('voiceNav.personalHelp') }}</p>
					<p v-if="prefs.personalModel">
						{{ t(prefs.live ? 'voiceNav.live' : 'voiceNav.after') }}
					</p>
					<label v-if="prefs.source === 'personal' && prefs.personalModel">
						<input
							v-model="prefs.rememberSpeech"
							type="checkbox"
							data-navigation-remember-speech
						>
						<span>{{ t('voiceNav.rememberSpeech') }}<small>{{ t('voiceNav.manualCloud') }}</small></span>
					</label>
					<button
						v-if="prefs.source !== 'personal'"
						type="button"
						@click="prefs.source = 'personal'"
					>
						{{ t('voiceNav.usePersonal') }}
					</button>
				</template>
				<p v-else-if="!prefs.loading">
					{{ t(prefs.supported ? 'voiceNav.noEngine' : 'voiceNav.errors.unsupported') }}
				</p>
				<div class="manage">
					<BaseButton :to="{name: 'user.settings.ai', query: {tab: 'transcription'}}">
						{{ t('voiceNav.manageSpeech') }} <Icon icon="chevron-right" />
					</BaseButton>
					<BaseButton
						v-if="prefs.failed || prefs.optionsFailed || !prefs.loading && !prefs.local"
						@click="prefs.reload()"
					>
						{{ t('voiceNav.retry') }}
					</BaseButton>
				</div>
				<p v-if="prefs.optionsBusy">
					{{ t('voiceNav.loadingEngines') }}
				</p>
				<p v-else-if="prefs.optionsFailed">
					{{ t('voiceNav.checkFailed') }}
				</p>
				<label
					v-if="prefs.mode !== 'manual' && prefs.supported"
					class="nav-source"
				>
					{{ t('voiceNav.pause') }}
					<select
						v-model="prefs.pause"
						data-navigation-pause
					>
						<option value="adaptive">{{ t('voiceNav.adaptive') }}</option>
						<option :value=".5">{{ t('voiceNav.shortPause') }}</option>
						<option :value=".8">{{ t('voiceNav.normalPause') }}</option>
						<option :value="1.2">{{ t('voiceNav.longPause') }}</option>
					</select>
				</label>
				<p v-if="prefs.mode !== 'manual' && prefs.pause === 'adaptive' && prefs.supported">
					{{ t('voiceNav.adaptiveHelp') }}
				</p>
				<label v-if="prefs.local && prefs.source === 'local' && prefs.supported">
					<input
						v-model="prefs.autoStart"
						type="checkbox"
						data-navigation-auto
					>
					<span>{{ t('voiceNav.autoStart') }}<small>{{ t('voiceNav.autoStartHelp') }}</small></span>
				</label>
			</section>
			<section>
				<h4>{{ t('voiceNav.understanding') }}</h4>
				<label v-if="prefs.supported">
					<input
						v-model="prefs.reviewFirst"
						type="checkbox"
						data-navigation-review
					>
					<span>{{ t('voiceNav.reviewFirst') }}<small>{{ t('voiceNav.reviewFirstHelp') }}</small></span>
				</label>
				<label v-if="prefs.assistant || prefs.allowAssistant">
					<input
						v-model="prefs.allowAssistant"
						type="checkbox"
						data-navigation-assistant
					>
					<span>{{ t('voiceNav.assistant') }}<small>{{ t('voiceNav.assistantHint') }}</small></span>
				</label>
				<p v-else>
					{{ t('voiceNav.assistantMissing') }}
				</p>
				<label
					v-if="prefs.assistant && prefs.allowAssistant && prefs.hasOptions"
					class="nav-source"
				>
					{{ t('voiceNav.template') }}
					<select
						:value="prefs.staleProfile ? '__missing__' : prefs.profileID"
						data-navigation-profile
						@change="prefs.chooseProfile(($event.target as HTMLSelectElement).value)"
					>
						<option
							v-if="prefs.staleProfile"
							value="__missing__"
							disabled
						>{{ t('voiceNav.chooseTemplate') }}</option>
						<option
							v-for="item in prefs.profiles"
							:key="item.id"
							:value="item.id"
						>
							{{ item.name || t('voiceNav.defaultTemplate') }} · {{ item.model }}
							{{ item.shared_by ? ' · ' + t('aiSharing.by', {username: item.shared_by}) : '' }}
						</option>
					</select>
				</label>
				<p
					v-if="prefs.staleProfile"
					role="alert"
				>
					{{ t('voiceNav.errors.profile') }}
				</p>
				<p v-if="prefs.allowAssistant">
					{{ t('voiceNav.independent') }}
				</p>
				<div class="manage">
					<BaseButton :to="{name: 'tcy-ai', query: {panel: 'preferences'}}">
						{{ t('voiceNav.manageProfiles') }} <Icon icon="chevron-right" />
					</BaseButton>
				</div>
			</section>
			<VoiceAliases :aliases="aliases" />
			<slot />
			<section>
				<h4>{{ t('voiceNav.playback') }}</h4>
				<label>
					<input
						v-model="prefs.announce"
						type="checkbox"
						data-navigation-announce
					>
					<span>{{ t('voiceNav.announce') }}</span>
				</label>
				<label>
					<input
						v-model="prefs.readReplies"
						type="checkbox"
						data-navigation-replies
					>
					<span>{{ t('voiceNav.readReplies') }}</span>
				</label>
				<p>{{ t('voiceNav.playbackHint') }}</p>
			</section>
			<p class="privacy">
				{{ t('voiceNav.privacy') }}
			</p>
			<button
				class="prefs-done"
				type="button"
				data-navigation-done
				@click="prefs.showSettings = false"
			>
				{{ t('voiceNav.done') }}
			</button>
		</div>
	</details>
</template>

<style lang="scss" scoped>
.nav-prefs {
	text-align: start;
	border-block-start: 1px solid var(--border-subtle);
	font-size: var(--text-sm);
	margin-block-start: .875rem;
	scroll-margin-block-start: 3.25rem;

	summary {
		cursor: pointer;
		list-style: none;
		display: flex;
		align-items: center;
		gap: .5rem;
		padding-block: .8rem .35rem;
		color: var(--text-primary);
		font-weight: 570;

		&::-webkit-details-marker {
			display: none;
		}

		span {
			flex-shrink: 0;
		}

		small {
			overflow: hidden;
			font-weight: 450;
			white-space: nowrap;
			text-overflow: ellipsis;
			margin-inline-start: auto;
			color: var(--text-secondary);
		}

		svg:last-child {
			transition: transform var(--motion-base) var(--ease-enter);
		}
	}

	&[open] summary svg:last-child {
		transform: rotate(180deg);
	}
}

.nav-prefs-body {
	display: grid;
	gap: .75rem;
	padding-block: .7rem;
	min-inline-size: 0;
	grid-template-columns: minmax(0, 1fr);

	section {
		padding: .9rem;
		background: color-mix(in srgb, var(--surface-selected) 42%, var(--surface));
		border-radius: 1.125rem;
		display: grid;
		gap: .65rem;
		grid-template-columns: minmax(0, 1fr);
	}

	h4, p {
		margin: 0;
	}

	h4 {
		font-weight: 650;
		font-size: var(--text-sm);
	}

	label {
		display: flex;
		align-items: flex-start;
		gap: .625rem;
		cursor: pointer;
		line-height: 1.45;
	}

	input {
		flex: none;
		inline-size: 1.125rem;
		block-size: 1.125rem;
		margin: 0;
		accent-color: var(--primary);
	}

	small, p {
		display: block;
		font-size: var(--text-xs);
		color: var(--text-secondary);
		line-height: 1.55;
		text-wrap: pretty;
	}

	small {
		margin-block-start: .2rem;
	}

	select {
		font: inherit;
		inline-size: 100%;
		min-inline-size: 0;
		text-overflow: ellipsis;
		padding: .35rem .5rem;
		background: var(--surface);
		color: var(--text-primary);
		border: 1px solid var(--border-default);
		border-radius: .75rem;
		min-block-size: 2.5rem;
		cursor: pointer;
	}

	.nav-source {
		display: grid;
		align-items: center;
		grid-template-columns: minmax(0, 6em) minmax(0, 1fr);
	}

	.manage {
		display: flex;
		gap: .5rem;
		justify-content: space-between;
	}

	a, button {
		display: inline-flex;
		align-items: center;
		gap: .375rem;
		color: var(--accent-text);
		font-weight: 580;
		font-size: var(--text-sm);
		min-block-size: 1.875rem;
	}

	.prefs-done {
		background: var(--primary);
		color: white;
		justify-content: center;
		min-block-size: 2.7rem;
		border-radius: 1rem;
	}

	@media (width <= 520px) {
		select {
			font-size: 1rem;
		}

		.nav-source {
			grid-template-columns: minmax(0, 1fr);
			gap: .2rem;
		}
	}
}
</style>
