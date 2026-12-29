import { canonical } from '../core/projectEntry'

/** The public link hash is a bearer credential. Strip it before creating the
 * navigation object. A reload retains only a guest marker, never a user login. */
export function invitation(url: URL, guest = false) {
	const legacy = /^\/share\/([^/]+)\/auth\/?$/.exec(url.pathname)
	const fragment = url.hash.startsWith('#share-auth-token=')
		? url.hash.slice('#share-auth-token='.length)
		: undefined
	if (!legacy && fragment === undefined && !guest && url.pathname !== '/share/open') return
	const raw = fragment ?? legacy?.[1] ?? ''
	const share =
		/^[a-zA-Z0-9_-]{1,40}$/.test(raw) && (!legacy || fragment === undefined || raw === legacy[1]) ? raw : ''
	const page = /^\/projects\/(\d+)(?:\/(\d+))?\/?$/.exec(canonical(url).pathname)
	const task = /^\/tasks\/(\d+)\/?$/.exec(url.pathname)
	const positive = (raw?: string | null) => {
		const n = Number(raw)
		return Number.isSafeInteger(n) && n > 0 ? n : 0
	}
	return {
		share,
		project: positive(page?.[1]),
		view: positive(page?.[2] ?? url.searchParams.get('view')),
		task: positive(task?.[1] ?? url.searchParams.get('task')),
	}
}
export type Invitation = NonNullable<ReturnType<typeof invitation>>
export function takeInvitation() {
	const initial = invitation(new URL(location.href), history.state?.asteringGuest === true)
	if (initial) history.replaceState({ asteringGuest: true }, '', '/share/open')
	return initial
}
