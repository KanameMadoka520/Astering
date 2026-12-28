// Remember a single, actually displayed destination for this sign-in.
// This list is deliberately narrower than the router. No login, invitation,
// token links, editor commands, external locations or arbitrary URL fields.
const readable =
	/^\/(?:projects(?:\/history|\/(?:[1-9]\d*|-[1-9]\d*)(?:\/(?:[1-9]\d*|versions))?)?|tasks\/(?:[1-9]\d*|by\/upcoming)|calendar|notes(?:\/[1-9]\d*)?|compass(?:\/(?:spaces|entries)\/[1-9]\d*)?|drive|ai|automations|teams|labels|user\/settings(?:\/(?:general|ai|push|storage|showcase|avatar|sessions))?)?$/u
const navigationFields = new Set([
	'view',
	'project',
	'task',
	'date',
	'selected',
	'at',
	'days',
	'week',
	'density',
	'done',
	'important',
	'lunar',
	'fold',
	'zoom',
	'bucket',
	'page',
	'kind',
	'sort',
	'order',
	'year',
	'tab',
	'segment',
	'panel',
	'show',
	'chat',
])

export function returnPath(url: URL, origin: string) {
	if (
		url.origin !== origin ||
		url.username ||
		url.password ||
		!readable.test(url.pathname) ||
		url.href.length > 2048 ||
		(url.hash && !/^#(?:compass-library|comment-[1-9]\d*)$/u.test(url.hash))
	)
		return
	for (const [key, value] of url.searchParams) {
		if (!navigationFields.has(key) || !/^[a-zA-Z0-9_:.+-]{0,80}$/u.test(value)) return
	}
	return url.pathname + url.search + url.hash
}

export class VoiceTrail {
	private displayed?: string
	private last?: string
	private owner?: AbortSignal
	visit(url: URL, account: AbortSignal) {
		const next = returnPath(url, location.origin)
		if (next && account === this.owner && next === this.displayed) return
		this.last = next && account === this.owner && !account.aborted ? this.displayed : undefined
		this.displayed = next
		this.owner = account
	}
	previous(url: URL, account: AbortSignal) {
		if (account !== this.owner || account.aborted || this.displayed !== returnPath(url, location.origin))
			return
		return this.last
	}
}
