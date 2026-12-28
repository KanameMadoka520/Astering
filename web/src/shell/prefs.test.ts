import { describe, expect, it } from 'vitest'
import { browserLanguage } from './prefs'

describe('built-in browser language fallback', () => {
	it.each([
		['zh-Hans-CN', ['en'], 'zh-CN'],
		['ZH_cn', [], 'zh-CN'],
		['fr', ['zh-CN'], 'en'],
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
