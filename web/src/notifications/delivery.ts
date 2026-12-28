import type { BarkSettings, BarkSettingsWritable } from '@sdk/types.gen'
export function normalize(raw?: string) {
	const value = raw?.trim().replace(/\/+$/, '') ?? ''
	if (!/^https:\/\/[^/]/.test(value) || value.length > 500 || /[@?#\s\\\x00-\x1F]/.test(value)) return ''
	try {
		const url = new URL(value)
		const decoded = decodeURIComponent(value)
		if (
			url.protocol !== 'https:' ||
			url.username ||
			url.password ||
			!url.hostname ||
			/[?#\\\x00-\x1F]/.test(decoded) ||
			decoded.includes('..') ||
			decoded.endsWith('/push')
		)
			return ''
		return value
	} catch {
		return ''
	}
}
/** Never spread a remote object into a credential form. No device key, even
 * from a nonconforming response, may become a password field default. */
export function draftFrom(settings: BarkSettings, zh: boolean) {
	return {
		revision: settings.revision ?? 0,
		server_url: settings.server_url ?? 'https://api.day.app',
		enabled: settings.enabled === true,
		scope: settings.scope ?? 'reminders',
		preview: settings.preview === true,
		language: settings.language ?? (zh ? 'zh-CN' : 'en'),
		level: settings.level ?? 'timeSensitive',
		device_key: '',
	} satisfies BarkSettingsWritable
}
export function containsDeviceKey(normalizedEndpoint: string, key: string) {
	return (
		!!normalizedEndpoint &&
		!!key &&
		decodeURIComponent(new URL(normalizedEndpoint).pathname).split('/').includes(key)
	)
}
export function deviceKeyUrlProblem(zh: boolean) {
	return zh ? '请从服务地址移除设备密钥。' : 'Remove the device key from the server URL.'
}
export function validation(draft: BarkSettingsWritable, saved: BarkSettings, zh: boolean) {
	const url = normalize(draft.server_url)
	if (!url)
		return zh
			? '请填写 HTTPS 服务地址，去掉密钥、查询参数和 /push。'
			: 'Use an HTTPS server URL without the key, query parameters or /push.'
	const key = draft.device_key || ''
	if (/[\s/?#\x00-\x1F]/.test(key) || new TextEncoder().encode(key).length > 300)
		return zh ? '仅填写设备密钥，不含网址和空格。' : 'Enter only the device key without a URL or spaces.'
	if (containsDeviceKey(url, key)) return deviceKeyUrlProblem(zh)
	if (!key && draft.enabled && (!saved.has_key || url !== normalize(saved.server_url)))
		return zh
			? '启用时须填写该服务地址的设备密钥。'
			: 'Enter a device key for this server before enabling push.'
	return ''
}
