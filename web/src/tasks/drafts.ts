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
export function clearTaskDrafts(id?: number) {
	try {
		for (const account of accounts(id)) {
			const names = keys(account)
			// The fence survives sign-out so a late save/ack in another tab cannot
			// re-create a discarded draft or erase a new draft with the same body.
			localStorage.setItem(
				generation(account),
				Array.from(crypto.getRandomValues(new Uint32Array(4))).join('.'),
			)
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
			lease = localStorage.getItem(stamp)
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
