import type { Session } from '../core/session'

// .81 stores the literal HTML (including an intentional empty edit), scoped by
// API, identity type and user. Exclude guest links even for writable projects.
const prefix = 'editorDraft-v2:'
const task = /^task-(?:description-\d+|comment-\d+(?:-edit-\d+)?)$/
const accounts = (id?: number) =>
	Number.isSafeInteger(id) && id! > 0
		? ['/api/v2', location.origin + '/api/v2'].map((url) => encodeURIComponent(url) + ':1:' + id)
		: []
const generation = (scope: string) => 'draftLease-v1:' + encodeURIComponent(scope)
const start = (scope: string) => prefix + scope + ':'
function keys(scope: string) {
	const entries: string[] = []
	const base = start(scope)
	for (let i = 0; i < localStorage.length; i++) {
		const name = localStorage.key(i)
		if (name?.startsWith(base) && task.test(name.slice(base.length))) entries.push(name)
	}
	return entries
}
export function localTaskDrafts(id?: number) {
	try {
		return accounts(id).flatMap(keys).length
	} catch {
		return 0
	}
}
const ticket = () => Array.from(crypto.getRandomValues(new Uint32Array(4))).join('.')
const taskStamp = (scope: string, id: number) => generation(scope) + ':task:' + id

// Rich drafts contain the whole old description or edited comment. Preserve
// them when write access alone is lost, but forget the whole draft after
// losing read access. Invalidate outstanding writers in both .81 API scopes.
export function revokeTaskDrafts(user: number | undefined, id: number) {
	if (typeof location === 'undefined' || !Number.isSafeInteger(id) || id < 1) return
	for (const owner of accounts(user)) {
		try {
			const base = start(owner)
			const description = base + 'task-description-' + id
			const comment = base + 'task-comment-' + id
			const entries = keys(owner).filter(
				(k) => k === description || k === comment || k.startsWith(comment + '-edit-'),
			)
			try {
				localStorage.setItem(taskStamp(owner, id), ticket())
			} finally {
				// Removal can still succeed if storage is over quota.
				for (const name of entries) localStorage.removeItem(name)
			}
		} catch {
			/* Storage may be disabled. Never keep displaying content. */
		}
	}
}

export function clearTaskDrafts(id?: number) {
	try {
		for (const account of accounts(id)) {
			const names = keys(account)
			// The fence survives sign-out so a late save/ack in another tab cannot
			// re-create a discarded draft or erase a new draft with the same body.
			localStorage.setItem(generation(account), ticket())
			for (let i = localStorage.length - 1; i >= 0; i--) {
				const entry = localStorage.key(i)
				if (entry?.startsWith(generation(account) + ':task:')) localStorage.removeItem(entry)
			}
			for (const name of names) localStorage.removeItem(name)
		}
		return true
	} catch {
		return false
	}
}
export function taskDraft(session: Pick<Session, 'user' | 'guest' | 'signal'>, id: number, comment?: number) {
	if (session.guest || session.signal.aborted) return
	const name =
		comment === undefined
			? 'task-description-' + id
			: 'task-comment-' + id + (comment ? '-edit-' + comment : '')
	if (!task.test(name)) return
	try {
		const owners = accounts(session.user.id)
		const scope = owners.find((owner) => localStorage.getItem(start(owner) + name) !== null) ?? owners[0]
		if (!scope) return
		const key = start(scope) + name
		const stamp = generation(scope),
			lease = localStorage.getItem(stamp),
			taskKey = taskStamp(scope, id),
			permission = localStorage.getItem(taskKey)
		let expected = localStorage.getItem(key)
		return {
			get text() {
				return expected
			},
			write(value: string | null) {
				try {
					if (
						session.signal.aborted ||
						localStorage.getItem(stamp) !== lease ||
						localStorage.getItem(taskKey) !== permission ||
						localStorage.getItem(key) !== expected
					)
						return false
					if (expected !== value) {
						if (value === null) localStorage.removeItem(key)
						else localStorage.setItem(key, value)
						expected = value
					}
					return true
				} catch {
					return false
				}
			},
			acknowledge(saved: string) {
				return expected === saved && this.write(null)
			},
		}
	} catch {
		return
	}
}
