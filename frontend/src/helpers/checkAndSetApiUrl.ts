import {readPublicInfo} from '@/client/queries/publicInfo'
import {assertClientRequestContext, captureClientRequestContext} from '@/client/requestContext'
import {useConfigStore} from '@/stores/config'
import {useAuthStore} from '@/stores/auth'
import {removeToken} from '@/helpers/auth'
import {configureApiClient} from '@/client/http'
import {queryClient} from '@/client/queryClient'
import {
	getApiBaseUrl,
	InvalidApiUrlProvidedError,
	NoApiUrlProvidedError,
	normalizeApiUrl,
} from '@/helpers/apiUrl'

const API_DEFAULT_PORT = '3456'

export const ERROR_NO_API_URL = 'noApiUrlProvided'

function candidateUrls(pUrl: string): string[] {
	let url = normalizeApiUrl(pUrl)
	if (url === '' || url.startsWith('/')) {
		url = window.location.host + url
	}

	if (!url.startsWith('http://') && !url.startsWith('https://')) {
		url = `${window.location.protocol}//${url}`
	}

	let urlToCheck: URL
	try {
		urlToCheck = new URL(url)
	} catch {
		throw new InvalidApiUrlProvidedError()
	}

	if (urlToCheck.username || urlToCheck.password || urlToCheck.search || urlToCheck.hash) {
		throw new InvalidApiUrlProvidedError()
	}
	const candidates = [normalizeApiUrl(urlToCheck.toString())]
	if (urlToCheck.port !== API_DEFAULT_PORT) {
		urlToCheck.port = API_DEFAULT_PORT
		candidates.push(normalizeApiUrl(urlToCheck.toString()))
	}
	return candidates
}

function resolveApiRoot(url: string): string | null {
	try {
		return new URL(normalizeApiUrl(url) || '/', window.location.href).href
	} catch {
		return null
	}
}

let generation = 0

export const checkAndSetApiUrl = (pUrl: string | undefined | null): Promise<string> => {
	if (pUrl === null || typeof pUrl === 'undefined') throw new NoApiUrlProvidedError()
	return selectApi(candidateUrls(pUrl))
}

async function selectApi(candidates: string[]) {
	const current = ++generation
	const oldUrl = window.API_URL
	const oldApiBase = getApiBaseUrl()
	const owner = captureClientRequestContext()
	const storedUrl = localStorage.getItem('API_URL')
	function check() {
		assertClientRequestContext(owner)
		if (current !== generation || localStorage.getItem('API_URL') !== storedUrl) {
			throw new DOMException('Server selection changed', 'AbortError')
		}
	}

	// Keep every authenticated read pinned to the current server while a
	// candidate is still unverified. Only the last selection can take effect.
	let failure: unknown = new InvalidApiUrlProvidedError()
	for (const candidate of candidates) {
		check()
		let config
		try {
			config = await readPublicInfo(candidate + '/api/v2')
		} catch (error) {
			check()
			failure = error
			continue
		}
		check()
		if (resolveApiRoot(storedUrl ?? oldUrl) !== resolveApiRoot(candidate)) {
			removeToken()
			const authStore = useAuthStore()
			authStore.setAuthenticated(false)
			authStore.setSession(null)
		}
		window.API_URL = candidate
		if (getApiBaseUrl() !== oldApiBase) {
			configureApiClient()
			queryClient.clear()
		}
		useConfigStore().setConfig(config)
		localStorage.setItem('API_URL', candidate)
		return candidate
	}
	throw failure
}
