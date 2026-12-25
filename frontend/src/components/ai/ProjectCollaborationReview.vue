<script setup lang="ts">
import {computed} from 'vue'
import {useI18n} from 'vue-i18n'
import {grantLevels, type CollaborationPreview} from '@/helpers/projectCollaboration'

const props = defineProps<{preview: CollaborationPreview, disabled: boolean}>()
const emit = defineEmits<{edit: [updated: string]}>()
const {t, locale} = useI18n({useScope: 'global'})

const size = computed(() => {
	if (props.preview.kind !== 'image') return ''
	const bytes = props.preview.bytes
	const mb = bytes >= 1024 ** 2
	return new Intl.NumberFormat(locale.value, {
		style: 'unit',
		unit: mb ? 'megabyte' : 'kilobyte',
		maximumFractionDigits: 1,
	}).format(bytes / (mb ? 1e6 : 1e3))
})

function change(event: Event) {
	const preview = props.preview
	if (preview.kind !== 'share' || props.disabled) return
	const select = event.target as HTMLSelectElement
	const updated = preview.edited(select.value)
	// Keep the confirmed value visible until the server has protected
	// the new permission and current membership with a fresh preview.
	select.value = preview.change.permission
	if (updated) emit('edit', updated)
}
</script>

<template>
	<div class="collaboration-review">
		<strong v-if="preview.project">
			<bdi>{{ preview.project.title }}</bdi> · #{{ preview.project.id }}
		</strong>
		<template v-if="preview.kind === 'share'">
			<span>
				<bdi v-if="preview.name">{{ preview.name }} · </bdi>
				<bdi>@{{ preview.change.username }}</bdi> · #{{ preview.change.userId }}
			</span>
			<div class="role-change">
				<span>{{ t('agent.collaboration.direct') }}</span>
				<span>{{ t(`agent.collaboration.${preview.from}`) }}</span>
				<span aria-hidden="true">→</span>
				<strong v-if="preview.change.permission === 'none'">{{ t('agent.collaboration.none') }}</strong>
				<select
					v-else
					:aria-label="t('agent.collaboration.newRole')"
					:value="preview.change.permission"
					:disabled="disabled"
					@change="change"
				>
					<option
						v-for="role in grantLevels"
						:key="role"
						:value="role"
					>
						{{ t(`agent.collaboration.${role}`) }}
					</option>
				</select>
			</div>
			<span
				v-if="preview.change.permission === 'admin'"
				class="admin-warning"
			>
				{{ t('agent.collaboration.adminWarning') }}
			</span>
			<span v-if="preview.children">{{ t('agent.collaboration.children', {count: preview.children}) }}</span>
			<span v-if="preview.notify">{{ t('agent.collaboration.notify') }}</span>
			<span>{{ t('agent.collaboration.current', {role: t(`agent.collaboration.${preview.effective}`)}) }}</span>
		</template>
		<span v-else-if="preview.kind === 'clear'">{{ t('agent.collaboration.clearHint') }}</span>
		<template v-else>
			<img
				:src="preview.preview"
				:alt="preview.name"
				decoding="async"
				referrerpolicy="no-referrer"
			>
			<span><bdi>{{ preview.name }}</bdi> · {{ preview.width }} × {{ preview.height }} · {{ size }}</span>
			<span v-if="preview.host">{{ t('agent.collaboration.remote') }} · <bdi>{{ preview.host }}</bdi></span>
			<span>{{ t(preview.reused ? 'agent.collaboration.useDrive' : 'agent.collaboration.toDrive') }}</span>
			<span v-if="preview.project">
				{{ t(preview.replacing ? 'agent.collaboration.replace' : 'agent.collaboration.visible') }}
			</span>
		</template>
	</div>
</template>

<style scoped lang="scss">
.collaboration-review {
	display: grid;
	grid-template-columns: minmax(0, 1fr);
	gap: var(--space-2);
	padding: var(--space-3);
	border: 1px solid var(--border-subtle);
	border-radius: var(--radius-md);
	background: var(--surface-sunken);
	line-height: var(--leading-normal);
	overflow-wrap: anywhere;

	img {
		inline-size: 100%;
		max-block-size: min(15rem, 33dvh);
		border-radius: var(--radius-sm);
		object-fit: contain;
	}

	strong { color: var(--text-primary); }
}

.role-change {
	display: flex;
	align-items: center;
	flex-wrap: wrap;
	gap: var(--space-2);

	select {
		max-inline-size: 100%;
		min-block-size: 2.75rem;
		padding-inline: var(--space-2);
		border: 1px solid var(--border-default);
		border-radius: var(--radius-md);
		background: var(--surface);
		color: inherit;
		font: inherit;

		&:focus-visible { @include focus-ring; }
	}
}

.admin-warning { font-weight: 600; }
</style>
