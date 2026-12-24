<script setup lang="ts">
import {computed, ref} from 'vue'
import {useI18n} from 'vue-i18n'
import type {ShareControl} from '@/client/generated'
import type {AIConnection} from '@/client/queries/tcyAi'
import {formatDateShort} from '@/helpers/time/formatDate'

const props = defineProps<{
	items: AIConnection[]
	controls: ShareControl[]
}>()
const {t} = useI18n({useScope: 'global'})
const search = ref('')
const filters = ['filterAll', 'filterActive', 'filterPrivate', 'filterChat', 'filterAudio'] as const
const filter = ref<typeof filters[number]>('filterAll')
const active = computed(() => props.controls.filter(c => c.count > 0))
const grants = computed(() => active.value.reduce((sum, c) => sum + c.count, 0))

// This overview uses only counts from the caller's settings. Usernames are
// requested only inside the dialog for the connection the owner opens.
const visible = computed(() => {
	const controls = new Map(props.controls.map(c => [c.connection_id, c]))
	const term = search.value.trim().normalize('NFKC').toLowerCase()
	const rows = []
	for (const model of props.items) {
		const control = controls.get(model.id)
		if (!control) continue
		if (filter.value === 'filterActive' && !control.count) continue
		if (filter.value === 'filterPrivate' && control.count) continue
		if (filter.value === 'filterChat' && model.kind !== 'chat') continue
		if (filter.value === 'filterAudio' && model.kind !== 'transcription') continue
		if (term && ![model.name, model.model].some(text => text?.normalize('NFKC').toLowerCase().includes(term))) continue
		rows.push({model, control})
	}
	return rows
})
</script>

<template>
	<section
		class="tcy-panel share-overview"
		aria-labelledby="manage-sharing"
	>
		<header>
			<h2 id="manage-sharing">
				{{ t('aiSharing.manageTitle') }}
			</h2>
			<p>{{ t('aiSharing.manageHelp') }}</p>
			<strong class="share-summary">
				{{ t('aiSharing.overview', {total: items.length, active: active.length, grants}) }}
			</strong>
		</header>
		<div class="share-filters">
			<input
				v-model="search"
				type="search"
				class="input"
				maxlength="180"
				autocomplete="off"
				:placeholder="t('aiSharing.manageSearch')"
				:aria-label="t('aiSharing.manageSearch')"
			>
			<select
				v-model="filter"
				class="input"
				:aria-label="t('aiSharing.manageFilter')"
				data-share-filter
			>
				<option
					v-for="key in filters"
					:key="key"
					:value="key"
				>
					{{ t('aiSharing.' + key) }}
				</option>
			</select>
		</div>
		<ul
			v-if="visible.length"
			class="outgoing"
		>
			<li
				v-for="{model, control} in visible"
				:key="model.id"
			>
				<span
					class="model-icon"
					:class="{'is-speech': model.kind === 'transcription'}"
				>
					<Icon
						:icon="model.kind === 'chat' ? 'robot' : 'microphone'"
						aria-hidden="true"
					/>
				</span>
				<div class="identity">
					<strong dir="auto">{{ model.name }}</strong>
					<p>
						{{ t(model.kind === 'chat' ? 'aiSharing.filterChat' : 'aiSharing.filterAudio') }}
						· <bdi>{{ model.model }}</bdi>
					</p>
					<small
						v-if="control.count"
						:class="{'has-date': control.next_expiry}"
					>
						{{ control.next_expiry ? t('aiSharing.grantsEnd', {date: formatDateShort(control.next_expiry)}) : t('aiSharing.manualEnd') }}
					</small>
				</div>
				<div class="action">
					<slot :model="model" />
				</div>
			</li>
		</ul>
		<p
			v-else
			role="status"
		>
			{{ t('aiSharing.noMatches') }}
			<XButton
				type="button"
				class="is-small"
				variant="tertiary"
				@click="search = ''; filter = 'filterAll'"
			>
				{{ t('aiSharing.resetFilters') }}
			</XButton>
		</p>
	</section>
</template>

<style lang="scss" scoped>
.share-overview {
	display: grid;
	grid-template-columns: minmax(0, 1fr);
	container-type: inline-size;
	gap: var(--space-3);

	h2 {
		font-size: 1.125rem;
		font-weight: 650;
		margin: 0;
	}

	p {
		font-size: var(--text-sm);
		line-height: 1.5;
		color: var(--text-secondary);
		margin-block: .2rem;
	}
}

.share-summary {
	display: block;
	margin-block-start: .45rem;
	font-size: .85rem;
	font-weight: 600;
	color: var(--primary);
}

.share-filters {
	display: grid;
	grid-template-columns: minmax(0, 1fr) minmax(8rem, 12rem);
	gap: .5rem;

	.input {
		min-inline-size: 0;
		min-block-size: 2.65rem;
		inline-size: 100%;
		text-overflow: ellipsis;
	}

	select.input {
		appearance: auto;
		cursor: pointer;
	}

	@container (max-width: 25rem) {
		grid-template-columns: minmax(0, 1fr);
	}
}

.outgoing {
	list-style: none;
	margin: 0;
	padding: 0;

	li {
		display: grid;
		grid-template-columns: auto minmax(0, 1fr) auto;
		align-items: center;
		gap: .55rem .85rem;
		padding-block: .8rem;
		border-block-start: 1px solid var(--border-subtle);
	}

	li:last-child {
		padding-block-end: 0;
	}

	.model-icon {
		display: grid;
		place-items: center;
		border-radius: .75rem;
		inline-size: 2.45rem;
		aspect-ratio: 1;
		color: var(--primary);
		background: color-mix(in srgb, currentColor 9%, transparent);

		&.is-speech {
			color: color-mix(in srgb, var(--primary) 36%, #0ba477);
		}
	}

	.identity {
		overflow-wrap: anywhere;
	}

	small {
		font-size: .78rem;
		color: var(--primary);
	}

	.has-date {
		color: var(--text-secondary);
	}

	@container (max-width: 30rem) {
		li {
			grid-template-columns: auto minmax(0, 1fr);
		}

		.model-icon {
			align-self: start;
			inline-size: 2rem;
		}

		.action {
			grid-column: 2;

			--control-height-sm: 2.6rem;
		}
	}
}
</style>
