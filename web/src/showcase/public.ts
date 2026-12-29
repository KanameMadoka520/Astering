import { createClient } from '@sdk/client'
import { tcyShowcasePublic } from '@sdk/sdk.gen'
import { page, slugOK } from './model'
import type { Lang } from '../board/types'

// Visitors use a separate SDK client. This module must never import Session or
// the authenticated request interceptor, even in an already signed-in browser.
const client = createClient({
	baseUrl: location.origin + '/api/v2',
	credentials: 'omit',
	mode: 'same-origin',
	referrerPolicy: 'no-referrer',
	redirect: 'error',
	cache: 'no-store',
})
export class PublicationNetworkError extends Error {}

export async function published(slug: string, lang: Lang, signal: AbortSignal) {
	if (!slugOK(slug)) throw new Error('Unpublished')
	const { data, response } = await tcyShowcasePublic({
		client,
		path: { slug },
		headers: { 'Accept-Language': lang },
		signal,
		throwOnError: false,
	})
	signal.throwIfAborted()
	if (!response) throw new PublicationNetworkError()
	if (!data) throw new Error('Unpublished')
	return page(data, slug)
}
