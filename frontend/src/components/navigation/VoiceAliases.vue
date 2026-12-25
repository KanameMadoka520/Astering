<script setup lang="ts">
import {computed, ref, watch} from 'vue'
import {useI18n} from 'vue-i18n'
import VoiceSettingsGroup from './VoiceSettingsGroup.vue'

import type {VoiceAliases, SpokenAlias} from '@/composables/navigation/useVoiceAliases'
import {places, samePhrase, validPhrase} from '@/helpers/navigation/aliases'

const props = defineProps<{aliases: VoiceAliases}>()
const {t} = useI18n({useScope: 'global'})
const items = computed(() => props.aliases.items.value)
const current = computed(() => props.aliases.current.value)
const revision = computed(() => props.aliases.revision.value)
const failed = computed(() => props.aliases.failed.value)
const loading = computed(() => props.aliases.loading.value)
const saving = computed(() => props.aliases.saving.value)
const error = computed(() => props.aliases.error.value)
const phrase = ref('')
const input = ref<HTMLInputElement>()
const original = ref<SpokenAlias>()
const selected = ref('home')
watch(current, place => {
	if (!original.value && !phrase.value) selected.value = place ? 'current' : 'home'
}, {immediate: true})
const revisionAtEdit = ref<number>()
const removing = ref<SpokenAlias>()
const notice = ref<'saved' | 'removed'>()

const formError = computed(() => {
	if (revisionAtEdit.value !== undefined && revisionAtEdit.value !== revision.value) return 'conflict'
	if (!original.value && items.value.length >= 48) return 'limit'
	if (!phrase.value) return undefined
	if (!validPhrase(phrase.value)) return 'invalid'
	if (items.value.some(item => item !== original.value && samePhrase(item.phrase, phrase.value))) return 'duplicate'
	return undefined
})
const target = computed(() => {
	if (selected.value === 'current') return current.value
	if (selected.value === 'keep') return original.value
	const page = places.find(place => place === selected.value)
	return page ? {page, resource_id: undefined} : undefined
})

function label(item: Pick<SpokenAlias, 'page' | 'resource_id'>) {
	const page = t('voiceNav.pages.' + item.page)
	return item.resource_id ? page + ' · #' + item.resource_id : page
}

function reset(item?: SpokenAlias) {
	original.value = item
	phrase.value = item?.phrase ?? ''
	selected.value = item ? 'keep' : current.value ? 'current' : 'home'
	removing.value = undefined
	revisionAtEdit.value = item ? revision.value : undefined
	notice.value = undefined
	props.aliases.clearError()
	if (item) input.value?.focus()
}

async function submit() {
	if (formError.value || saving.value || !target.value || !phrase.value || failed.value || loading.value) return
	const {page, resource_id} = target.value
	const updated = {phrase: phrase.value.trim(), page, ...(resource_id ? {resource_id} : {})}
	const aliases = original.value ? items.value.map(item => item === original.value ? updated : item) : [...items.value, updated]
	if (await props.aliases.replace({revision: revision.value, aliases})) {
		reset()
		notice.value = 'saved'
	}
}

async function remove(item: SpokenAlias) {
	if (saving.value || !items.value.includes(item)) return
	if (removing.value !== item) {
		removing.value = item
		notice.value = undefined
		return
	}
	const aliases = items.value.filter(row => row !== item)
	if (await props.aliases.replace({revision: revision.value, aliases})) {
		reset()
		notice.value = 'removed'
	}
}

watch(revision, () => { removing.value = undefined })
</script>

<template>
	<VoiceSettingsGroup
		class="shortcuts"
		data-navigation-aliases
		:title="t('voiceNav.aliases.title')"
		:count="items.length"
		:limit="48"
		@expand="aliases.prepare"
	>
		<template #icon>
			<Icon icon="star" />
		</template>
		<div
			v-if="failed"
			class="feedback"
		>
			<span role="alert">{{ t('voiceNav.aliases.failed') }}</span>
			<button
				type="button"
				@click="aliases.refresh()"
			>
				{{ t('voiceNav.retry') }}
			</button>
		</div>
		<p v-else-if="loading && !items.length">
			{{ t('voiceNav.loading') }}
		</p>
		<template v-else>
			<p>{{ t('voiceNav.aliases.help') }}</p>
			<form @submit.prevent="submit">
				<label>
					{{ t('voiceNav.aliases.phrase') }}
					<input
						ref="input"
						v-model="phrase"
						data-voice-alias-input
						:disabled="saving"
						:placeholder="t('voiceNav.aliases.example')"
						maxlength="48"
						autocomplete="off"
						@input="notice = undefined"
					>
				</label>
				<label>
					{{ t('voiceNav.aliases.destination') }}
					<select
						v-model="selected"
						data-voice-alias-target
						:disabled="saving"
					>
						<option
							v-if="original"
							value="keep"
						>{{ t('voiceNav.aliases.keep', {target: label(original)}) }}</option>
						<option
							v-if="current"
							value="current"
						>{{ t('voiceNav.aliases.current', {target: label(current)}) }}</option>
						<option
							v-for="page in places"
							:key="page"
							:value="page"
						>{{ t('voiceNav.pages.' + page) }}</option>
					</select>
				</label>
				<div class="shortcuts-actions">
					<button
						v-if="original"
						type="button"
						:disabled="saving"
						@click="reset()"
					>
						{{ t('voiceNav.cancel') }}
					</button>
					<button
						type="submit"
						class="save"
						data-voice-alias-save
						:disabled="Boolean(formError || loading || saving || !phrase || !target)"
					>
						{{ t(original ? 'voiceNav.aliases.save' : 'voiceNav.aliases.add') }}
					</button>
				</div>
			</form>
			<p
				v-if="formError || error || notice"
				role="status"
				class="feedback"
			>
				{{ t('voiceNav.aliases.' + (formError || error || notice)) }}
			</p>
			<ul v-if="items.length">
				<li
					v-for="item in items"
					:key="item.phrase"
					data-voice-alias-item
				>
					<span>
						<strong>{{ item.phrase }}</strong>
						<small>{{ label(item) }}</small>
						<small v-if="!validPhrase(item.phrase)">{{ t('voiceNav.aliases.reserved') }}</small>
					</span>
					<button
						v-if="removing === item"
						type="button"
						:disabled="saving"
						@click="removing = undefined"
					>
						{{ t('voiceNav.cancel') }}
					</button>
					<button
						v-else
						:aria-label="t('voiceNav.aliases.rename', {name: item.phrase})"
						type="button"
						data-voice-alias-edit
						:disabled="saving"
						@click="reset(item)"
					>
						<Icon icon="pen" />
					</button>
					<button
						:aria-label="removing === item ? t('voiceNav.aliases.confirm') : t('voiceNav.aliases.remove', {name: item.phrase})"
						type="button"
						data-voice-alias-remove
						:disabled="saving"
						@click="remove(item)"
					>
						<template v-if="removing === item">
							{{ t('voiceNav.aliases.confirm') }}
						</template>
						<Icon
							v-else
							icon="trash-alt"
						/>
					</button>
				</li>
			</ul>
			<p>{{ t('voiceNav.aliases.privacy') }}</p>
		</template>
	</VoiceSettingsGroup>
</template>

<style lang="scss" scoped>
.shortcuts {
	container-type: inline-size;

	li, .shortcuts-actions {
		display: flex;
		align-items: center;
		gap: .5rem;
	}

	span {
		flex: 1;
		overflow-wrap: anywhere;
	}

	p, small {
		display: block;
		font-size: var(--text-xs);
		color: var(--text-secondary);
		line-height: 1.5;
		margin: 0;
	}

	form, label {
		display: grid;
		gap: .4rem;
		min-inline-size: 0;
	}

	form {
		margin-block: .7rem;
		align-items: end;
		grid-template-columns: repeat(auto-fit, minmax(min(100%, 10rem), 1fr));
	}

	input, select, button {
		background: var(--surface);
		color: var(--text-primary);
		border: 1px solid var(--border-default);
		border-radius: .75rem;
		padding: .4rem .6rem;
		font-size: inherit;
		min-block-size: 2.5rem;
		min-inline-size: 0;
	}

	input, select {
		inline-size: 100%;
		text-overflow: ellipsis;
	}

	button {
		cursor: pointer;
		display: inline-grid;
		place-items: center;
		min-inline-size: 2.5rem;

		&:disabled {
			opacity: .6;
			cursor: default;
		}

		&:enabled:hover {
			border-color: var(--primary);
		}
	}

	.shortcuts-actions {
		grid-column: 1 / -1;
		justify-content: flex-end;
		flex-wrap: wrap;
	}

	.save {
		background-color: var(--primary);
		color: var(--primary-invert);
	}

	.feedback {
		margin-block: .6rem;
		color: var(--text-primary);
	}

	ul {
		list-style: none;
		margin-block: .6rem;
		margin-inline: 0;
		padding: 0;
		max-block-size: 16rem;
		overflow-y: auto;
	}

	li {
		border-block-start: 1px solid var(--border-subtle);
		padding-block: .5rem;
		flex-wrap: wrap;
	}

	@container (width < 24rem) {
		input, select {
			font-size: 1rem;
		}
	}
}
</style>
