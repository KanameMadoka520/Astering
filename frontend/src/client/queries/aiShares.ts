import {queryOptions, useQueryClient, type QueryClient} from '@tanstack/vue-query'
import {
	aiConnectionShareChoose,
	type SharedChoice,
	aiConnectionShareTargets,
	aiConnectionShareGrant,
	aiConnectionShareRevoke,
	type AiConnectionShareTargetsData,
	type AiConnectionShareGrantData,
	type AiShareTarget,
} from '@/client/generated'
import {
	assertClientRequestContext,
	isClientRequestContextCurrent,
	captureClientRequestContext,
	type ClientRequestContext,
} from '@/client/requestContext'
import {contextFetch} from '@/client/requestContextFetch'
import {contextMutationOptions} from './contextMutation'
import {useSecretMutation} from './secretMutation'
import {aiSettingsKey, nextShareRefresh, refreshConnectionChoices} from './aiConnectionEvents'
import {normalizeAISettings} from './tcyAi'
import {toPaginated} from './pagination'

const shareKeys = {
	targets: (owner: ClientRequestContext) => ['ai-share-recipients', owner] as const,
}
type ShareSearch = AiConnectionShareTargetsData['query']
export type ShareInput = AiConnectionShareGrantData['body']

export function shareRecipientsQuery(query: ShareSearch, owner = captureClientRequestContext()) {
	return queryOptions({
		queryKey: [...shareKeys.targets(owner), query] as const,
		queryFn: async ({signal}) => {
			assertClientRequestContext(owner)
			const {data} = await aiConnectionShareTargets({
				query,
				signal,
				fetch: contextFetch(owner),
			})
			signal.throwIfAborted()
			assertClientRequestContext(owner)
			return toPaginated<AiShareTarget>(data, query.page ?? 1)
		},
		meta: {handlesError: true},
		staleTime: 0,
		gcTime: 0,
		retry: false,
		refetchOnWindowFocus: 'always',
		refetchInterval: result => nextShareRefresh(result.state.data?.items),
	})
}

function refreshOwner(client: QueryClient, owner: ClientRequestContext) {
	// Never keep the authorization dialog pending on a slow secondary read.
	void client.invalidateQueries({queryKey: shareKeys.targets(owner)})
	void client.invalidateQueries({queryKey: aiSettingsKey})
}

export function grantConnectionOptions(owner: ClientRequestContext) {
	return contextMutationOptions({
		mutationFn: async (body: ShareInput, {request}) => (await aiConnectionShareGrant({
			body,
			fetch: contextFetch(request),
		})).data.added,
		onSettled: async (_, client) => refreshOwner(client, owner),
		toastError: () => false,
	}, owner)
}

export function revokeConnectionOptions(owner: ClientRequestContext) {
	return contextMutationOptions({
		mutationFn: async (id: string, {request}) => {
			await aiConnectionShareRevoke({
				path: {id},
				fetch: contextFetch(request),
			})
		},
		onSettled: async (_, client) => refreshOwner(client, owner),
		toastError: () => false,
	}, owner)
}

export function useGrantConnection(owner: ClientRequestContext) {
	return useSecretMutation(grantConnectionOptions(owner))
}

export function useRevokeConnection(owner: ClientRequestContext) {
	return useSecretMutation(revokeConnectionOptions(owner))
}

export function chooseSharedConnectionOptions(client: QueryClient, owner: ClientRequestContext) {
	return contextMutationOptions({
		mutationFn: async (body: SharedChoice, {request}) => {
			await client.cancelQueries({queryKey: aiSettingsKey})
			assertClientRequestContext(request)
			try {
				return normalizeAISettings((await aiConnectionShareChoose({
					body,
					fetch: contextFetch(request),
				})).data)
			} catch (error) {
				if (isClientRequestContextCurrent(request)) void client.invalidateQueries({queryKey: aiSettingsKey})
				throw error
			}
		},
		onSuccess: data => {
			client.setQueryData(aiSettingsKey, data)
			void refreshConnectionChoices(client, false)
		},
		toastError: () => false,
	}, owner)
}

export function useChooseSharedConnection(owner: ClientRequestContext) {
	return useSecretMutation(chooseSharedConnectionOptions(useQueryClient(), owner))
}
