import {afterEach, describe, expect, it, vi} from 'vitest'

import {getBrowserLanguage, i18n, setLanguage, type SupportedLocale} from './index'

describe('language selection', () => {
	afterEach(async () => {
		vi.restoreAllMocks()
		await setLanguage('en')
	})

	it.each([
		['zh', 'zh-CN'],
		['zh-Hans-CN', 'zh-CN'],
		['zh-SG', 'zh-CN'],
		['zh-Hant-HK', 'zh-TW'],
		['zh-TW', 'zh-TW'],
		['de', 'de-DE'],
		['fr-FR', 'fr-FR'],
		['en-US', 'en'],
	])('matches %s on a browser or a WebView', (language, locale) => {
		vi.spyOn(navigator, 'language', 'get').mockReturnValue(language)
		expect(getBrowserLanguage()).toBe(locale)
	})

	it('discards a late response if the next language was already bundled', async () => {
		const pending = setLanguage('ar-SA')
		await setLanguage('en')
		await pending
		expect(i18n.global.locale.value).toBe('en')
		expect(document.documentElement.lang).toBe('en')
		expect(document.documentElement.dir).toBe('ltr')
		await setLanguage('ar-SA')
		expect(document.documentElement.dir).toBe('rtl')
		expect(await setLanguage('invalid' as SupportedLocale)).toBe('en')
		expect(document.documentElement.dir).toBe('ltr')
	})
})
