export type Theme = 'auto' | 'light' | 'dark' | 'stars'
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
