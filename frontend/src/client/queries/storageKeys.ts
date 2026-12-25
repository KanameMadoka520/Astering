import type {ClientRequestContext} from '@/client/requestContext'
import type {StorageFileQuery, StorageConversationQuery} from './storage'

export const storageKeys = {
	all: ['personal-storage'] as const,
	summary: (context: ClientRequestContext) => [...storageKeys.all, 'summary', context] as const,
	files: (context: ClientRequestContext, query: StorageFileQuery) =>
		[...storageKeys.all, 'files', context, query] as const,
	conversations: (context: ClientRequestContext, query: StorageConversationQuery) =>
		[...storageKeys.all, 'conversations', context, query] as const,
}
