// Account identifiers remain byte-compatible with the .81 settings API.
// The historical Swiss language ID is not a valid Intl locale.
export const languages = {
	en: 'English',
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
} as const

export type Locale = keyof typeof languages
export type ChangeLanguage = (locale: Locale) => void
export const locales = Object.keys(languages) as Locale[]
export const isLocale = (value: unknown): value is Locale =>
	typeof value === 'string' && Object.hasOwn(languages, value)

export const labelLanguage = (locale: Locale) => (locale === 'de-swiss' ? 'de-CH' : locale)
export const baseLanguage = (locale: Locale) => (locale === 'zh-TW' || locale === 'zh-CN' ? 'zh-CN' : 'en')
export const direction = (locale: Locale) =>
	locale === 'ar-SA' || locale === 'he-IL' || locale === 'fa-IR' ? 'rtl' : 'ltr'

export function matchLocale(choice: string): Locale {
	const tag = choice.trim().toLowerCase().replaceAll('_', '-')
	if (/^zh-(?:hant|hk|mo|tw)(?:-|$)/.test(tag)) return 'zh-TW'
	if (/^zh(?:-|$)/.test(tag)) return 'zh-CN'
	if (/^(?:de-ch|gsw)(?:-|$)/.test(tag)) return 'de-swiss'
	if (/^nb(?:-|$)/.test(tag)) return 'no-NO'
	return (
		locales.find((x) => x.toLowerCase() === tag) ??
		locales.find((x) => x.toLowerCase().startsWith(tag.split('-')[0] + '-')) ??
		'en'
	)
}
