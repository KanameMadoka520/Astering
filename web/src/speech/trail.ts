import { originKind } from '../drive/model'
import { mealLocation } from '../wellness/links'

// Keep a bounded, in-memory trail of safe destinations for this sign-in.
// This list is deliberately narrower than the router. No login, invitation,
// token links, editor commands, external locations or arbitrary URL fields.
const readable =
	/^\/(?:projects(?:\/history|\/(?:[1-9]\d*|-[1-9]\d*)(?:\/(?:[1-9]\d*|versions))?)?|tasks\/(?:[1-9]\d*|by\/upcoming)|calendar|wellness|time-tracking|notifications|notes(?:\/[1-9]\d*)?|compass(?:\/(?:spaces|entries)\/[1-9]\d*)?|drive|ai|automations|teams|labels|user\/settings(?:\/(?:general|ai|push|storage|showcase|avatar|sessions|email-update|totp|feeds|caldav))?)?$/u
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
	'day',
	'type',
	'file',
	'scope',
	'state',
	'version',
	'section',
	'from',
	'to',
	'chat',
])

function taskFile(url: URL) {
	if (!/^#file-[1-9]\d*$/u.test(url.hash)) return false
	if (/^\/tasks\/[1-9]\d*$/u.test(url.pathname)) return true
	// A resolved /tasks/:id link is replaced with the project's task drawer.
	const tasks = url.searchParams.getAll('task')
	return (
		/^\/projects\/[1-9]\d*(?:\/[1-9]\d*)?$/u.test(url.pathname) &&
		tasks.length === 1 &&
		/^[1-9]\d*$/u.test(tasks[0] ?? '')
	)
}

export function returnPath(url: URL, origin: string) {
	if (
		url.origin !== origin ||
		url.username ||
		url.password ||
		!readable.test(url.pathname) ||
		url.href.length > 2048 ||
		(url.hash &&
			!/^#(?:compass-library|comment-[1-9]\d*)$/u.test(url.hash) &&
			!taskFile(url))
	)
		return
	for (const [key, value] of url.searchParams) {
		if (url.pathname === '/drive' && (key === 'search' || key === 'category')) {
			if ([...value].length > 255 || /[\p{Cc}<>]/u.test(value)) return
			continue
		}
		if (url.pathname === '/drive' && key === 'images' && value === 'true') continue
		if (url.pathname === '/drive' && key === 'origin' && originKind(value)) continue
		if (url.pathname === '/wellness' && key === 'entry' && mealLocation(url.pathname + url.search)) continue
		if (url.pathname === '/ai' && key === 'source' && value === 'drive') continue
		if (!navigationFields.has(key) || !/^[a-zA-Z0-9_:.+-]{0,80}$/u.test(value)) return
	}
	return url.pathname + url.search + url.hash
}

export function parentLocation(url: URL, origin: string) {
	if (!returnPath(url, origin)) return
	const parent = new URL(url)
	if (parent.searchParams.has('task')) {
		parent.searchParams.delete('task')
		if (/^#(?:comment|file)-/u.test(parent.hash)) parent.hash = ''
	} else if (taskFile(parent)) {
		parent.hash = ''
	} else if (parent.pathname === '/drive' && parent.searchParams.has('file')) {
		parent.searchParams.delete('file')
	} else if (parent.pathname === '/drive' && parent.searchParams.has('project')) {
		parent.searchParams.delete('project')
	} else if (parent.pathname === '/drive' && parent.searchParams.has('type')) {
		parent.searchParams.delete('type')
	} else if (parent.pathname === '/drive' && parent.searchParams.has('origin')) {
		parent.searchParams.delete('origin')
	} else if (/^\/notes\/\d+$/u.test(parent.pathname)) {
		parent.pathname = '/notes'
		parent.searchParams.delete('segment')
		parent.searchParams.delete('section')
	} else if (parent.pathname === '/notes' && parent.searchParams.has('scope')) {
		parent.searchParams.delete('scope')
		parent.searchParams.delete('page')
	} else if (parent.pathname === '/ai' && parent.searchParams.has('panel')) {
		parent.searchParams.delete('panel')
	} else if (/^\/compass\/spaces\/\d+$/u.test(parent.pathname) && parent.searchParams.has('kind')) {
		parent.searchParams.delete('kind')
		parent.hash = ''
	} else if (/^\/compass\/(?:spaces|entries)\/\d+$/u.test(parent.pathname)) {
		return '/compass'
	} else if (/^\/projects\/(?:-?[1-9]\d*)(?:\/|$)/u.test(parent.pathname)) {
		return '/projects'
	} else if (parent.pathname === '/wellness' && parent.searchParams.has('tab')) {
		parent.searchParams.delete('tab')
	} else if (parent.pathname === '/wellness' && parent.searchParams.has('entry')) {
		parent.searchParams.delete('entry')
	} else if (parent.pathname.startsWith('/user/settings/')) {
		return '/user/settings'
	} else return
	const path = returnPath(parent, origin)
	return path === returnPath(url, origin) ? undefined : path
}

export type Direction = 'back' | 'forward'

export class VoiceTrail {
	private displayed?: string
	private past: string[] = []
	private future: string[] = []
	private owner?: AbortSignal

	clear = () => {
		this.owner?.removeEventListener('abort', this.clear)
		this.displayed = undefined
		this.past = []
		this.future = []
		this.owner = undefined
	}

	visit(url: URL, account: AbortSignal, replace = false) {
		const next = returnPath(url, location.origin)
		if (!next || account.aborted) {
			this.clear()
			return
		}
		if (account !== this.owner) {
			this.clear()
			this.owner = account
			account.addEventListener('abort', this.clear, { once: true })
		}
		if (next === this.displayed) return
		if (!replace) {
			if (this.displayed) this.past = [...this.past.slice(-15), this.displayed]
			this.future = []
		}
		this.displayed = next
		this.owner = account
	}

	destination(url: URL, account: AbortSignal, direction: Direction) {
		if (account !== this.owner || account.aborted || this.displayed !== returnPath(url, location.origin))
			return
		return (direction === 'back' ? this.past : this.future).at(-1)
	}

	previous(url: URL, account: AbortSignal) {
		return this.destination(url, account, 'back')
	}

	move(
		url: URL,
		account: AbortSignal,
		direction: Direction,
		go: (path: string) => boolean,
		allowParent = false,
	) {
		if (account !== this.owner || account.aborted) return 'unavailable'
		const known = this.destination(url, account, direction)
		const next =
			known ?? (direction === 'back' && allowParent ? parentLocation(url, location.origin) : undefined)
		if (!next) return 'unavailable'
		if (!go(next)) return 'stayed'
		const current = returnPath(url, location.origin)
		if (current) {
			if (direction === 'back') {
				if (known) this.past.pop()
				this.future.push(current)
			} else {
				this.future.pop()
				this.past.push(current)
			}
		}
		this.displayed = next
		return 'moved'
	}
}
