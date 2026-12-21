<script setup lang="ts">
import {computed} from 'vue'
import {useI18n} from 'vue-i18n'
import type {SharedConnection} from '@/client/generated'
import type {AISettings} from '@/client/queries/tcyAi'
import type {ConnectionRole} from '@/helpers/aiConnections'
import {formatDateShort} from '@/helpers/time/formatDate'

const props = defineProps<{
	items: SharedConnection[]
	settings: AISettings
	rolesDirty: boolean
	savingPart: string
	locked: boolean
}>()
const emit = defineEmits<{
	choose: [connection: SharedConnection, role: ConnectionRole]
	roles: []
}>()
const {t} = useI18n({useScope: 'global'})

const chat = computed(() => props.items[0]?.kind === 'chat')
const roles = computed<ConnectionRole[]>(() => chat.value ? ['assistant', 'cleanup'] : ['transcription'])

function label(model: SharedConnection, role: ConnectionRole) {
	if (props.settings[role] === model.id) return t('aiSharing.assigned.' + role)
	return t('aiSharing.assign.' + role)
}
function choose(model: SharedConnection, role: ConnectionRole) {
	if (props.locked || props.rolesDirty) return
	emit('choose', model, role)
}
</script>

<template>
	<section
		class="incoming"
		aria-labelledby="received-models-title"
	>
		<header>
			<h2 id="received-models-title">
				<Icon
					icon="share-alt"
					aria-hidden="true"
				/>
				{{ t('aiSharing.incoming') }}
				<span class="count">{{ items.length }}</span>
			</h2>
			<p>{{ t(chat ? 'aiSharing.incomingChat' : 'aiSharing.incomingAudio') }}</p>
		</header>
		<div
			v-if="rolesDirty"
			class="incoming__hint"
		>
			{{ t('aiSharing.rolesDirty') }}
			<XButton
				type="button"
				class="is-small"
				variant="secondary"
				@click="emit('roles')"
			>
				{{ t('modelSettings.roles') }}
			</XButton>
		</div>
		<article
			v-for="model in items"
			:key="model.id"
			class="shared-model"
			:aria-label="model.name"
		>
			<div class="shared-model__details">
				<div class="shared-model__heading">
					<strong dir="auto">{{ model.name }}</strong>
					<span class="shared-model__owner">{{ t('aiSharing.by', {username: model.shared_by}) }}</span>
				</div>
				<p>
					<bdi>{{ model.model }}</bdi>
					<span v-if="model.host"> · <bdi>{{ model.host }}</bdi></span>
				</p>
				<ul class="tags-list">
					<li v-if="chat && model.resolved?.input_types?.includes('image')">
						{{ t('aiSharing.vision') }}
					</li>
					<li v-if="chat">
						{{ t(model.allow_automations ? 'aiSharing.withSchedules' : 'aiSharing.manualOnly') }}
					</li>
					<li v-if="!chat && model.short_live">
						{{ t('aiSharing.shortLive') }}
					</li>
					<li v-if="!chat && model.notes_live">
						{{ t('aiSharing.notesLive') }}
					</li>
					<li>{{ model.expires_at ? t('aiSharing.until', {date: formatDateShort(model.expires_at)}) : t('aiSharing.openEnded') }}</li>
				</ul>
			</div>
			<div class="shared-model__actions">
				<XButton
					v-for="role in roles"
					:key="role"
					type="button"
					class="is-small"
					variant="secondary"
					:class="{'is-assigned': settings[role] === model.id}"
					:icon="settings[role] === model.id ? 'check' : undefined"
					:aria-pressed="settings[role] === model.id"
					:aria-disabled="locked || rolesDirty"
					:loading="savingPart === model.id + '-' + role"
					:aria-label="settings[role] === model.id ? t('aiSharing.clearRole', {role: t('aiSharing.role.' + role)}) : label(model, role)"
					:title="settings[role] === model.id ? t('aiSharing.clearRole', {role: t('aiSharing.role.' + role)}) : undefined"
					@click="choose(model, role)"
				>
					{{ label(model, role) }}
				</XButton>
			</div>
		</article>
	</section>
</template>

<style lang="scss" scoped>
.incoming {
	container-type: inline-size;
	background: linear-gradient(115deg, color-mix(in srgb, var(--primary) 5%, var(--surface)), var(--surface) 75%);
	border: 1px solid color-mix(in srgb, var(--primary) 16%, var(--border-subtle));
	border-radius: var(--radius-lg);
	padding-inline: clamp(.8rem, 3vw, 1.2rem);
	color: var(--text-primary);
	overflow-wrap: anywhere;
	min-inline-size: 0;

	header {
		padding-block: var(--space-4);
	}

	h2 {
		display: flex;
		align-items: center;
		gap: var(--space-2);
		font-size: var(--text-lg);
		margin: 0;
	}

	h2 svg, .count {
		color: var(--primary);
	}

	p, .count, &__hint {
		font-size: var(--text-sm);
	}

	p {
		color: var(--text-secondary);
		margin: var(--space-1) 0 0;
		line-height: 1.55;
	}

	&__hint {
		padding-block-end: var(--space-3);
	}
}

.shared-model, .shared-model__heading, .shared-model__actions, .tags-list {
	display: flex;
	align-items: center;
	flex-wrap: wrap;
	gap: var(--space-2);
	min-inline-size: 0;
}

.shared-model {
	padding-block: var(--space-4);
	border-block-start: 1px solid var(--border-subtle);
	gap: var(--space-3);

	&__details {
		flex: 1 1 19rem;
		min-inline-size: 0;
	}

	&__heading {
		row-gap: var(--space-1);
	}

	&__owner {
		color: var(--primary);
		font-size: var(--text-sm);
	}

	&__actions {
		margin-inline-start: auto;

		@container (max-width: 39rem) {
			inline-size: 100%;

			> * {
				--control-height-sm: 2.6rem;

				flex: 1 1 auto;
			}
		}

		.is-assigned {
			border-color: var(--primary);
			background: var(--surface-active);
			color: var(--primary);
		}
	}
}

.tags-list {
	list-style: none;
	font-size: var(--text-xs);
	padding: 0;
	margin: var(--space-2) 0 0;
	color: var(--text-secondary);

	li {
		border-radius: var(--radius-md);
		padding: .19rem .48rem;
		background: var(--surface-sunken);
	}
}
</style>
