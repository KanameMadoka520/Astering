import {computed, onScopeDispose, ref} from 'vue'
import {useMutation, useQuery, useQueryClient} from '@tanstack/vue-query'
import {useRoute} from 'vue-router'

import {saveVoiceAliases, voiceAliasesQuery, type VoiceAliasBook} from '@/client/queries/navigation'
import {captureClientRequestContext, isClientRequestContextCurrent} from '@/client/requestContext'
import {aliasTarget, currentBookmark, mightBeAlias, safeAlias, type SpokenAlias} from '@/helpers/navigation/aliases'
import {useBaseStore} from '@/stores/base'
import type {useCommandInput} from './useCommandInput'

export function useVoiceAliases(speech: ReturnType<typeof useCommandInput>) {
	const owner = captureClientRequestContext()
	const queryClient = useQueryClient()
	const route = useRoute()
	const base = useBaseStore()
	const active = ref(true)
	const requested = ref(false)
	const error = ref<'conflict' | 'failed'>()
	const current = computed(() => {
		const view = route.name === 'project.view' && base.currentProjectId === Number(route.params.projectId) &&
			base.currentProjectViewId === Number(route.params.viewId) ? base.currentProjectViewKind : undefined
		return currentBookmark(route, view === 'kanban' ? 'board' : view)
	})
	const enabled = computed(() => active.value && (requested.value || speech.hasAliases.value))
	const options = voiceAliasesQuery(owner)
	const query = useQuery({...options, enabled})
	const items = computed(() => (query.data.value?.aliases ?? []).filter(safeAlias))
	const invalid = computed(() => items.value.length !== (query.data.value?.aliases?.length ?? 0))
	const failed = computed(() => query.isError.value || invalid.value)
	const mutation = useMutation({
		mutationFn: (body: VoiceAliasBook) => saveVoiceAliases(owner, body),
		gcTime: 0,
		retry: false,
		networkMode: 'always',
		meta: {handlesError: true},
	})

	function valid() {
		return active.value && isClientRequestContextCurrent(owner)
	}

	function prepare() {
		if (requested.value || !valid()) return
		requested.value = true
	}

	function canPredict(input: string) {
		return !speech.loading.value && !speech.failed.value &&
			(!enabled.value || !failed.value && !query.isFetching.value && query.data.value !== undefined &&
				!mightBeAlias(items.value, input))
	}

	async function lookup(input: string) {
		if (speech.loading.value) await speech.reload()
		if (!valid() || !enabled.value) return
		if (!query.data.value || query.isFetching.value) await query.refetch({cancelRefetch: false})
		if (!valid() || failed.value || !query.data.value) throw new Error('Voice shortcuts unavailable')
		return aliasTarget(items.value, input)
	}

	// Carry the revision displayed by the editor, never a later revision
	// that may have arrived while the user was typing in a second tab.
	async function replace(book: VoiceAliasBook) {
		if (!valid() || mutation.isPending.value || failed.value || !query.data.value) return false
		error.value = undefined
		try {
			const stored = await mutation.mutateAsync({aliases: book.aliases, revision: book.revision})
			if (!valid()) return false
			await queryClient.cancelQueries({queryKey: options.queryKey, exact: true})
			if (!valid()) return false
			queryClient.setQueryData(options.queryKey, stored)
			return true
		} catch (cause) {
			if (!valid()) return false
			const conflict = (cause as {status?: number})?.status === 409
			error.value = conflict ? 'conflict' : 'failed'
			if (conflict) await query.refetch()
			return false
		} finally {
			mutation.reset()
		}
	}

	onScopeDispose(() => { active.value = false })
	return {
		items,
		current,
		prepare,
		canPredict,
		lookup,
		replace,
		error,
		clearError: () => { error.value = undefined },
		revision: computed(() => query.data.value?.revision ?? 0),
		failed,
		loading: computed(() => query.isFetching.value || !query.data.value),
		saving: mutation.isPending,
		refresh: () => query.refetch(),
	}
}

export type VoiceAliases = ReturnType<typeof useVoiceAliases>
export type {SpokenAlias}
