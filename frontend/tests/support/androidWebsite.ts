import type {Page} from '@playwright/test'
import {apiRootUrl} from './apiUrl'

export const origin = 'https://astering-layout.test'

function loopbackURL(value: string) {
	const url = new URL(value)
	if (!['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)) {
		throw new Error('Android layout fixtures may forward only to local isolated services')
	}
	return url
}

// This uses actual application assets/API under a trusted HTTPS origin. It exercises
// native-aware web layout, not Android WindowInsets or a physical soft keyboard.
export async function nativeWebsite(page: Page, token: string, baseURL: string, versionCode = 68) {
	const frontend = loopbackURL(baseURL)
	const api = loopbackURL(apiRootUrl(process.env.API_URL || 'http://127.0.0.1:3456'))
	await page.route(`${origin}/**`, async route => {
		const request = route.request()
		const url = new URL(request.url())
		const response = await route.fetch({
			url: new URL(url.pathname + url.search, url.pathname.startsWith('/api/') ? api : frontend).href,
			maxRedirects: 0,
			headers: {
				...request.headers(),
				origin: frontend.origin,
				referer: new URL(url.pathname, frontend).href,
			},
		})
		await route.fulfill({response})
	})
	await page.routeWebSocket('wss://astering-layout.test/**', socket => socket.close())
	await page.addInitScript(({token, origin, versionCode}) => {
		if (location.origin !== origin) return
		localStorage.setItem('API_URL', origin)
		localStorage.setItem('token', token)
		const bridge: {
			postMessage: (encoded: string) => void,
			onmessage?: (event: {data: string}) => void,
		} = {
			postMessage(encoded) {
				const request = JSON.parse(encoded)
				const result = request.action === 'clientInfo' ? {
					version_name: `2.7.1-aster.${versionCode}`,
					version_code: versionCode,
					capabilities: {clientSettings: true},
				} : request.action === 'refresh' ? {token} : {}
				queueMicrotask(() => bridge.onmessage?.({data: JSON.stringify({
					id: request.id,
					ok: true,
					result,
				})}))
			},
		}
		window.AsteringNative = bridge
	}, {
		token,
		origin,
		versionCode,
	})
}
