import { afterEach, describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { baseLanguage, direction, isLocale, labelLanguage, languages, locales } from './locales'
import { loadDictionary, Messages } from './messages.svelte'
import { visualKey } from '../settings/preferred'

describe('the installed .81 languages', () => {
	afterEach(() => vi.unstubAllGlobals())
	it('keeps the original set, account codes and labels without importing the Vue application', () => {
		const src = readFileSync('../compat/v81/frontend/src/i18n/index.ts.txt', 'utf8')
		const original = src.split('export const SUPPORTED_LOCALES = {')[1]!.split('} as const')[0]!
		const entries = [...original.matchAll(/'([^']+)': '([^']+)'/g)].map(([, key, label]) => [key, label])
		expect(entries).toHaveLength(32)
		expect(Object.entries(languages)).toEqual(entries)
		for (const tag of locales) expect(() => new Intl.DateTimeFormat(labelLanguage(tag))).not.toThrow()
		expect(locales.filter((code) => direction(code) === 'rtl')).toEqual(['ar-SA', 'fa-IR', 'he-IL'])
	})
	it.each(locales)('can display %s without injecting placeholders or empty labels', async (code) => {
		vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
			expect(url.split('?')[0]?.endsWith('/' + code + '.json')).toBe(true)
			expect(init).toMatchObject({ credentials: 'omit', mode: 'same-origin', redirect: 'error' })
			return new Response(readFileSync('../assets/i18n/lang/' + code + '.json', 'utf8'))
		})
		const p = new Messages()
		await p.select(code)
		expect(p.active).toBe(code)
		expect(p.error).toBe(false)
		const fallback = baseLanguage(code) === 'en' ? 'Sign in' : '登录'
		if (baseLanguage(code) === code) {
			expect(p.text('user.auth.login', fallback)).toBe(fallback)
			return
		}
		const dictionary = (await loadDictionary(code)) as { user?: { auth?: { login?: string } } }
		expect(p.text('user.auth.login', fallback)).toBe(dictionary.user?.auth?.login || fallback)
		expect(p.text('user.auth.loginWith', fallback)).toBe(fallback)
	})
	it('never fetches a built-in or invalid key', async () => {
		const fetch = vi.fn()
		const p = new Messages(fetch)
		for (const code of ['en', 'zh-CN'] as const) await p.select(code)
		for (const entry of ['constructor', '__proto__', 'en/xyz', 'fr-FR ', null]) {
			expect(isLocale(entry)).toBe(false)
			await p.select(entry as 'en')
			expect(p.active).toBe('en')
		}
		expect(fetch).not.toHaveBeenCalled()
	})
	it('ignores a late response from a different account and reverts immediately on logout', async () => {
		let finish!: (dictionary: unknown) => void
		const p = new Messages((locale) =>
			locale === 'fr-FR'
				? new Promise((resolve) => (finish = resolve))
				: Promise.resolve({ user: { label: '日曆', empty: '  ', template: '{x}', markup: '<br>' } }),
		)
		const first = p.select('fr-FR')
		await p.select('zh-TW')
		finish({ user: { label: 'Calendrier' } })
		await first
		expect(p.text('user.label', 'fallback')).toBe('日曆')
		for (const key of ['user.empty', 'user.template', 'user.markup', 'missing', '__proto__']) {
			expect(p.text(key, 'fallback')).toBe('fallback')
		}
		await p.select('en')
		expect(p.text('user.label', 'fallback')).toBe('fallback')
	})
	it('failed language downloads do not prevent login or stick to the next choice', async () => {
		const load = vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValue({ t: 'Calendrier' })
		const p = new Messages(load)
		await p.select('fr-FR')
		expect([p.choice, p.active, p.error]).toEqual(['fr-FR', 'en', true])
		await p.select('fr-FR')
		expect(p.text('t', 'Calendar')).toEqual('Calendrier')
		expect([p.active, p.error]).toEqual(['fr-FR', false])
	})
	it('does not apply an override saved against a previous language or different account', () => {
		const key = (id: number, language: string) => visualKey({ id, settings: { language } }, 'lang')
		expect(new Set([key(1, 'fr-FR'), key(1, 'ar-SA'), key(1, 'zh-TW'), key(2, 'fr-FR')]).size).toBe(4)
		expect(key(1, 'unexpected')).toBe(key(1, ''))
	})
})
