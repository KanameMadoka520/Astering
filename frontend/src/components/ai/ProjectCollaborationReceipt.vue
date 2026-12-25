<script setup lang="ts">
import {useI18n} from 'vue-i18n'
import {RouterLink} from 'vue-router'
import type {CollaborationReceipt} from '@/helpers/projectCollaboration'

defineProps<{receipt: CollaborationReceipt}>()
const {t} = useI18n({useScope: 'global'})
</script>

<template>
	<div class="collaboration-receipt">
		<template v-if="receipt.kind === 'share'">
			<span>
				<bdi>@{{ receipt.username }}</bdi> ·
				{{ t('agent.collaboration.access', {
					direct: t(`agent.collaboration.${receipt.permission}`),
					effective: t(`agent.collaboration.${receipt.effective}`),
				}) }}
			</span>
			<RouterLink :to="{name: 'project.settings.share', params: {projectId: receipt.projectId}}">
				{{ t('agent.collaboration.viewSharing') }} · #{{ receipt.projectId }}
			</RouterLink>
		</template>
		<template v-else>
			<span v-if="receipt.kind === 'clear'">{{ t('agent.collaboration.cleared') }}</span>
			<template v-else>
				<span>{{ t(receipt.file.reused ? 'agent.collaboration.reused' : 'agent.collaboration.saved') }}</span>
				<RouterLink :to="{name: 'drive', query: {file: String(receipt.file.id)}}">
					<bdi>{{ receipt.file.name }}</bdi> · #{{ receipt.file.id }}
				</RouterLink>
			</template>
			<RouterLink
				v-if="receipt.kind !== 'save'"
				:to="{name: 'project.settings.background', params: {projectId: receipt.projectId}}"
			>
				{{ t('agent.collaboration.viewBackground') }} · #{{ receipt.projectId }}
			</RouterLink>
		</template>
	</div>
</template>

<style scoped lang="scss">
.collaboration-receipt {
	display: flex;
	align-items: center;
	flex-wrap: wrap;
	column-gap: var(--space-3);
	color: var(--text-secondary);
	font-size: var(--text-sm);
	line-height: var(--leading-normal);
	overflow-wrap: anywhere;

	a {
		display: inline-flex;
		align-items: center;
		min-block-size: 2.75rem;
		gap: var(--space-1);
		border-radius: var(--radius-sm);

		&:focus-visible { @include focus-ring; }
	}
}
</style>
