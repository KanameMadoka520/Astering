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

type DraftCleanup = {
	stamp: string
	drafts: string[]
	taskStamps?: string[]
}

function discardDrafts(scopes: DraftCleanup[]) {
	let complete = true
	function remove(key: string) {
		try {
			localStorage.removeItem(key)
		} catch {
			complete = false
		}
	}
	function advance({ stamp, taskStamps }: DraftCleanup) {
		try {
			localStorage.setItem(stamp, ticket())
		} catch {
			return false
		}
		// Removing a task fence before its account fence advances can revive an old writer.
		taskStamps?.forEach(remove)
		return true
	}
	const retry = scopes.filter((scope) => !advance(scope))
	for (const { drafts } of scopes) drafts.forEach(remove)
	// Space freed in one API scope can pay for a fence in the other.
	for (const scope of retry) if (!advance(scope)) complete = false
	return complete
}

// Rich drafts contain the whole old description or edited comment. Preserve
// them when write access alone is lost, but forget the whole draft after
// losing read access. Invalidate outstanding writers in both .81 API scopes.
export function revokeTaskDrafts(user: number | undefined, id: number) {
	if (typeof location === 'undefined' || !Number.isSafeInteger(id) || id < 1) return
	try {
		discardDrafts(
			accounts(user).map((owner) => {
				const base = start(owner)
				const description = base + 'task-description-' + id
				const comment = base + 'task-comment-' + id
				return {
					stamp: taskStamp(owner, id),
					drafts: keys(owner).filter(
						(key) => key === description || key === comment || key.startsWith(comment + '-edit-'),
					),
				}
			}),
		)
	} catch {
		/* Storage may be disabled. Never keep displaying content. */
	}
}

export function clearTaskDrafts(id?: number) {
	try {
		return discardDrafts(
			accounts(id).map((account) => {
				const stamp = generation(account)
				const taskStamps: string[] = []
				for (let i = 0; i < localStorage.length; i++) {
					const entry = localStorage.key(i)
					if (entry?.startsWith(stamp + ':task:')) taskStamps.push(entry)
				}
				return { stamp, drafts: keys(account), taskStamps }
			}),
		)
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
