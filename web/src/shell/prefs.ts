import { matchLocale, type Locale } from '../i18n/locales'

export type Theme = 'auto' | 'light' | 'dark' | 'stars'

// Accept the old public startup hint during session restoration only.
// Never infer a user, active account or saved preference from this key.
export function startupTheme(): Theme {
	const options = ['auto', 'light', 'dark', 'stars'] as const
	let fallback: Theme = 'auto'
	try {
		const previous = localStorage.getItem('vikunja-color-scheme')
		fallback = previous === 'starlight' ? 'stars' : (options.find((v) => v === previous) ?? 'auto')
	} catch {
		// Still try the application's own keys if only this legacy key is denied.
	}
	return readPreference('startup', options, readPreference('theme', options, fallback))
}

// Embedded browsers and privacy extensions sometimes expose only one of
// these two properties. An unavailable locale must not block initial login.
export function browserLanguage(device: Pick<Navigator, 'language' | 'languages'>): Locale {
	let primary: unknown
	try {
		primary = device.language
	} catch {
		/* Try the ordered list below. */
	}
	if (typeof primary !== 'string' || !primary.trim()) {
		try {
			primary = device.languages?.find((item) => typeof item === 'string' && item.trim())
		} catch {
			/* Use the built-in fallback. */
		}
	}
	return typeof primary === 'string' ? matchLocale(primary) : 'en'
}

export function readPreference<T extends string>(name: string, options: readonly T[], fallback: T): T {
	try {
		const value = localStorage.getItem('astering.ui.' + name)
		return options.find((v) => v === value) ?? fallback
	} catch {
		return fallback
	}
}
export function writePreference(name: string, value: string) {
	try {
		localStorage.setItem('astering.ui.' + name, value)
	} catch {
		/* Volatile mode. */
	}
}
