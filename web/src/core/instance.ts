import { getContext, setContext } from 'svelte'
import { instanceQuery } from './instanceInfo'
import { createQuery } from '@tanstack/svelte-query'
import type { Session } from './session'

const key = Symbol('instance')

/** Public instance metadata. Cache only in the current account's query client. */
export function provideInstance(session: Session) {
	const query = createQuery(() => instanceQuery(session))
	setContext(key, query)
	return query
}
export function instance() {
	return getContext<ReturnType<typeof provideInstance> | undefined>(key)
}

export function legalLink(value?: string) {
	if (!value) return
	try {
		const url = new URL(value)
		if (['https:', 'http:'].includes(url.protocol) && !url.username && !url.password) return url.href
	} catch {
		return
	}
}
