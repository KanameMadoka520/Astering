import type { PluralizationRule } from 'vue-i18n'
import { createI18n } from 'vue-i18n'
import langEN from './lang/en.json'

import { loadDayJsLocale } from '@/i18n/useDayjsLanguageSync.ts'
import dayjs from 'dayjs'
import localizedFormat from 'dayjs/plugin/localizedFormat'
import relativeTime from 'dayjs/plugin/relativeTime'

dayjs.extend(localizedFormat)
dayjs.extend(relativeTime)

export const SUPPORTED_LOCALES = {
	'en': 'English',
	'de-DE': 'Deutsch',
	'de-swiss': 'Schwizertütsch',
	'ru-RU': 'Русский',
	'fr-FR': 'Français',
	'vi-VN': 'Tiếng Việt',
	'it-IT': 'Italiano',
	'cs-CZ': 'Čeština',
	'pl-PL': 'Polski',
	'nl-NL': 'Nederlands',
	'pt-PT': 'Português',
	'zh-CN': '简体中文',
	'zh-TW': '繁體中文',
	'no-NO': 'Norsk Bokmål',
	'es-ES': 'Español',
	'da-DK': 'Dansk',
	'ja-JP': '日本語',
	'hu-HU': 'Magyar',
	'ar-SA': 'اَلْعَرَبِيَّةُ',
	'fa-IR': 'فارسی',
	'sl-SI': 'Slovenščina',
	'pt-BR': 'Português Brasileiro',
	'hr-HR': 'Hrvatski',
	'uk-UA': 'Українська',
	'lt-LT': 'Lietuvių Kalba',
	'bg-BG': 'Български',
	'ko-KR': '한국어',
	'tr-TR': 'Türkçe',
	'fi-FI': 'Suomi',
	'he-IL': 'עִבְרִית',
	'sv-SE': 'Svenska',
	'el-GR': 'Ελληνικά',
	// IMPORTANT: Also add new languages to useDayjsLanguageSync
	// IMPORTANT: Also add new languages to pkg/i18n/i18n.go
} as const

export type SupportedLocale = keyof typeof SUPPORTED_LOCALES

export const DEFAULT_LANGUAGE: SupportedLocale= 'en'

export type ISOLanguage = string

const RTL_LANGUAGES = ['ar-SA', 'he-IL', 'fa-IR'] as const

export function isRTLLanguage(locale: SupportedLocale): boolean {
	return RTL_LANGUAGES.includes(locale as typeof RTL_LANGUAGES[number])
}

// we load all messages async
export const i18n = createI18n({
	locale: DEFAULT_LANGUAGE,
	fallbackLocale: DEFAULT_LANGUAGE,
	legacy: false,
	pluralRules: {
		'ru-RU': (choice: number, choicesLength: number, orgRule?: PluralizationRule) => {
			if (choicesLength !== 3) {
				return orgRule ? orgRule(choice, choicesLength) : 0
			}
			const n = Math.abs(choice) % 100
			if (n > 10 && n < 20) {
				return 2
			}
			if (n % 10 === 1) {
				return 0
			}
			if (n % 10 >= 2 && n % 10 <= 4) {
				return 1
			}
			return 2
		},
	},
	messages: {
		[DEFAULT_LANGUAGE]: langEN,
	} as Record<SupportedLocale, typeof langEN>,
})

let latestRequest = 0

function applyLanguage(lang: SupportedLocale) {
	i18n.global.locale.value = lang
	document.documentElement.lang = lang
	document.documentElement.dir = isRTLLanguage(lang) ? 'rtl' : 'ltr'
	return lang
}

export async function setLanguage(lang: SupportedLocale): Promise<SupportedLocale | undefined> {
	const request = ++latestRequest
	if (!Object.hasOwn(SUPPORTED_LOCALES, lang)) return applyLanguage(DEFAULT_LANGUAGE)
	if (i18n.global.availableLocales.includes(lang)) return applyLanguage(lang)

	// Date formatting and messages can load in parallel. Neither a missing
	// locale nor a stalled network should keep login and the app shell blocked.
	void loadDayJsLocale(lang)
	const load = import(`./lang/${lang}.json`).then(messages => {
		i18n.global.setLocaleMessage(lang, messages.default)
		if (request === latestRequest) return applyLanguage(lang)
	}, () => {
		// English is bundled. Never retry by recursively requesting the same
		// browser language, which can be exactly the resource that just failed.
		if (request === latestRequest) return applyLanguage(DEFAULT_LANGUAGE)
	})
	let timer: ReturnType<typeof setTimeout> | undefined
	const budget = new Promise<undefined>(resolve => {
		timer = setTimeout(() => resolve(undefined), 800)
	})
	try {
		return await Promise.race([load, budget])
	} finally {
		clearTimeout(timer)
	}
}

export function getBrowserLanguage(): SupportedLocale {
	const browserLanguage = navigator.language.toLowerCase()
	if (/^zh-(?:hant|hk|mo|tw)(?:-|$)/.test(browserLanguage)) return 'zh-TW'
	if (/^zh(?:-|$)/.test(browserLanguage)) return 'zh-CN'

	const language = Object.keys(SUPPORTED_LOCALES).find(langKey => {
		const key = langKey.toLowerCase()
		return key === browserLanguage || key.startsWith(browserLanguage + '-')
	}) as SupportedLocale | undefined

	return language || DEFAULT_LANGUAGE
}
