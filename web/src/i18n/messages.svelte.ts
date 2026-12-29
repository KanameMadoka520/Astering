import type { Lang } from '../board/types'
import { baseLanguage, isLocale, labelLanguage, type Locale } from './locales'

// Only same-origin, content-hashed dictionaries from the build. No API payload,
// user text or project name is ever inspected to decide what to translate.
const dictionaries = import.meta.glob<string>(
	[
		'../../../frontend/src/i18n/lang/*.json',
		'!../../../frontend/src/i18n/lang/{en,zh-CN,ca-ES,eo-UY,ro-RO,sk-SK,sr-CS,th-TH}.json',
	],
	{ eager: true, import: 'default', query: '?url&no-inline' },
)

// A rejected import() can remain rejected for the life of a tab. Fetch
// public data instead so a retry never has to reload unfinished work.
export async function loadDictionary(locale: Locale) {
	const url = dictionaries['../../../frontend/src/i18n/lang/' + locale + '.json']
	if (!url) throw new RangeError('Unavailable dictionary')
	const controller = new AbortController()
	const timer = setTimeout(() => controller.abort(), 12_000)
	try {
		const response = await fetch(url, {
			credentials: 'omit',
			mode: 'same-origin',
			redirect: 'error',
			cache: import.meta.env.PROD ? 'force-cache' : 'no-cache',
			signal: controller.signal,
		})
		if (!response.ok) throw new Error('Unavailable dictionary')
		return (await response.json()) as unknown
	} finally {
		clearTimeout(timer)
	}
}

// Only plain messages. Vue plural rules, HTML and named placeholders must
// never be rendered as raw text in a control, hint or accessibility label.
function collect(source: unknown, out: Map<string, string>, prefix = '') {
	if (!source || typeof source !== 'object' || Array.isArray(source)) return
	for (const [part, value] of Object.entries(source)) {
		const key = prefix + part
		if (typeof value !== 'string') collect(value, out, key + '.')
		else if (value.trim() && !/[{}<>|@]/.test(value)) out.set(key, value)
	}
}

export class Messages {
	choice = $state<Locale>('en')
	active = $state<Locale>('en')
	error = $state(false)
	#messages = $state.raw<Map<string, string>>()
	#version = 0

	constructor(private load: (locale: Locale) => Promise<unknown> = loadDictionary) {}

	async select(locale: Locale) {
		const current = ++this.#version
		if (!isLocale(locale)) locale = 'en'
		this.choice = locale
		this.active = baseLanguage(locale)
		this.error = false
		this.#messages = undefined
		if (locale === this.active) return
		try {
			const raw = await this.load(locale)
			if (current !== this.#version) return
			const messages = new Map<string, string>()
			collect(raw, messages)
			if (!messages.size) throw new Error('Empty dictionary')
			this.#messages = messages
			this.active = locale
		} catch {
			if (current === this.#version) this.error = true
		}
	}

	text(key: string, fallback: string) {
		return this.#messages?.get(key) ?? fallback
	}
}

// One instance per client document. Selecting a different identity clears
// the previous dictionary synchronously, including on logout or offline.
export const messages = new Messages()
export const localize = (key: string, fallback: string) => messages.text(key, fallback)
export const dateLocale = (base: Lang) =>
	baseLanguage(messages.active) === base ? labelLanguage(messages.active) : base
