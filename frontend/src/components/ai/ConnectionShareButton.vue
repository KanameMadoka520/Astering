<script setup lang="ts">
import {computed, ref, watch} from 'vue'
import {useI18n} from 'vue-i18n'
import type {ShareControl} from '@/client/generated'
import type {AIConnection} from '@/client/queries/tcyAi'
import AIConnectionShareDialog from './AIConnectionShareDialog.vue'

const props = defineProps<{
	control?: ShareControl
	saved?: AIConnection
	locked: boolean
	edited: boolean
	manage?: boolean
}>()
const {t} = useI18n({useScope: 'global'})
const open = ref(false)
const count = computed(() => props.control?.count || 0)
const name = computed(() => props.saved?.name || props.saved?.model || '')
// A refreshed count is harmless. Never carry recipient selections across edits or providers.
watch(() => props.control?.version, () => { open.value = false })
</script>

<template>
	<template v-if="control && saved">
		<XButton
			type="button"
			class="is-small connection__share"
			icon="share-alt"
			variant="secondary"
			:aria-disabled="locked"
			:aria-label="t('aiSharing.title', {name})"
			@click="!locked && (open = true)"
		>
			{{ count ? t('aiSharing.shareCount', {count}, count) : t('aiSharing.share') }}
		</XButton>
		<AIConnectionShareDialog
			v-if="open"
			:control="control"
			:name="name"
			:model="saved.model"
			:chat="saved.kind === 'chat'"
			:show-grants="manage && count > 0"
			:edited="edited"
			@close="open = false"
		/>
	</template>
</template>
