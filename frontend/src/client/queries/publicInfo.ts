import {info, type VikunjaInfos} from '@/client/generated'
import {publicClient} from '@/client/publicClient'
import {ApiError} from '@/client/problem'
import {canonicalApiBaseUrl} from '@/client/requestContext'
import {InvalidApiUrlProvidedError} from '@/helpers/apiUrl'

// A server probe is independent of the authenticated client. Do not send
// cookies or a bearer token before the user has selected a working server.
export async function readPublicInfo(baseUrl: string): Promise<VikunjaInfos> {
	try {
		const response = await info({
			client: publicClient,
			baseUrl: canonicalApiBaseUrl(baseUrl),
			credentials: 'omit',
		})
		if (!response.data?.version) throw new InvalidApiUrlProvidedError()
		return response.data
	} catch (e) {
		throw e instanceof Error && !(e instanceof ApiError) ? e : new InvalidApiUrlProvidedError()
	}
}
