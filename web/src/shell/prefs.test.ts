import { afterEach, describe, expect, it, vi } from 'vitest'
import { browserLanguage, startupTheme } from './prefs'

describe('startup appearance', () => {
	afterEach(() => vi.unstubAllGlobals())
	it('understands the legacy palette until a current choice exists', () => {
		const prefs = new Map([['vikunja-color-scheme', 'starlight']])
		vi.stubGlobal('localStorage', { getItem: (key: string) => prefs.get(key) ?? null })
		expect(startupTheme()).toBe('stars')
		prefs.set('astering.ui.theme', 'dark')
		expect(startupTheme()).toBe('dark')
		prefs.set('astering.ui.startup', 'light')
		expect(startupTheme()).toBe('light')
		prefs.set('astering.ui.startup', 'untrusted')
		expect(startupTheme()).toBe('dark')
	})
	it('respects denied storage without persisting user data', () => {
		vi.stubGlobal('localStorage', {
			getItem: () => {
				throw new Error('restricted')
			},
		})
		expect(startupTheme()).toBe('auto')
	})
})

describe('built-in browser language fallback', () => {
	it.each([
		['zh-Hans-CN', ['en'], 'zh-CN'],
		['ZH_cn', [], 'zh-CN'],
		['fr', ['zh-CN'], 'fr-FR'],
		['fr-CA', ['zh-CN'], 'fr-FR'],
		['zh-Hant-HK', ['en'], 'zh-TW'],
		['zh_MO', [], 'zh-TW'],
		['ar-EG', [], 'ar-SA'],
		['de-CH', [], 'de-swiss'],
		['pt-BR', [], 'pt-BR'],
		['nb-NO', [], 'no-NO'],
		['zhunknown', ['zh-CN'], 'en'],
		['', ['', 'zh'], 'zh-CN'],
		[' ', [], 'en'],
	] as const)('handles %j with a secondary list', (language, languages, selected) => {
		expect(browserLanguage({ language, languages })).toBe(selected)
	})
	it('survives a blocked browser preference', () => {
		const restricted = {
			get language(): string {
				throw new Error('restricted')
			},
			languages: ['zh-Hans'],
		}
		expect(browserLanguage(restricted)).toBe('zh-CN')
		Object.defineProperty(restricted, 'languages', {
			get() {
				throw new Error('restricted')
			},
		})
		expect(browserLanguage(restricted)).toBe('en')
	})
})
