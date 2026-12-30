import * as sdk from '@sdk/sdk.gen'
import { ChangeSet, Transaction } from '@codemirror/state'
import type { EditorView } from '@codemirror/view'
import type { NotePeer, NoteUpdates } from '@sdk/types.gen'
import { creationKey } from '../core/creation'
import { Failure, type Session } from '../core/session'
import { paint } from './cursors'
import { difference, prepare, merge, type Sent } from './writing'
import { same, plain, type Article, type Text } from './model'

export interface Writer {
	save(): Promise<void>
	readSoon(): void
	append(text: string): void
}

export type LiveActions = {
	session: Session
	base(): Article
	form(): Text
	active(): boolean
	writable(): boolean
	commit(base: Article, fields: Text): void
	showPeers(list: NotePeer[]): void
	saving(active: boolean): void
	status(state: 'online' | 'offline' | 'retry' | 'failed'): void
	refresh(): Promise<Article>
	conflict(newest: Article): void
}

const status = (error: unknown) => (error instanceof Failure ? error.status : 0)
const accessError = (error: unknown) => [401, 403, 404].includes(status(error))

// One in-flight write per tab. Edits made while the server is replying are
// kept in a separate tail and are never cleared by an earlier acknowledgment.
export function liveWriting(view: EditorView, actions: LiveActions) {
	const { session } = actions
	const id = actions.base().id
	const life = new AbortController()
	const signal = AbortSignal.any([life.signal, session.signal])
	const request = { client: session.client, path: { id }, signal }
	const tab = creationKey()
	let pending = difference(actions.base().content, actions.form().content)
	let inflight: Sent | undefined
	let busy = false,
		queued = false,
		heartbeat = false,
		stopped = false
	let changedAt = 0,
		backoff = 0,
		failures = 0
	let retry: ReturnType<typeof setTimeout> | undefined
	let check: ReturnType<typeof setTimeout> | undefined
	let beat: ReturnType<typeof setTimeout> | undefined
	const available = () => !stopped && !signal.aborted
	const visible = () => available() && session.site.online && !document.hidden
	// Android keyboards can keep a composition open even when the user
	// only positioned the caret. Wait for active input, never for focus loss.
	const composing = () => view.composing && Date.now() - changedAt < 1600
	const outstanding = () => (inflight ? inflight.ops.compose(pending) : pending)

	function local(input: ChangeSet) {
		pending = pending.compose(input)
		changedAt = Date.now()
	}
	function schedule(delay = 65) {
		if (!available() || check !== undefined) return
		check = setTimeout(() => {
			check = undefined
			void pull()
		}, delay)
	}
	function readSoon() {
		queued = true
		if (!busy) schedule()
	}
	function kick() {
		if (queued && visible() && actions.active()) schedule(composing() ? 200 : 30)
	}
	function recovered() {
		failures = 0
		backoff = 0
		clearTimeout(retry)
		actions.status('online')
	}
	function recover(error: unknown) {
		if (!available()) return
		if (accessError(error)) {
			actions.showPeers([])
			void actions.refresh().catch(() => {})
			return
		}
		if (status(error) === 422 || status(error) === 413 || status(error) === 400) {
			actions.status('failed')
			return
		}
		actions.status(session.site.online ? 'retry' : 'offline')
		clearTimeout(retry)
		const delay = Math.min(20_000, 850 * 2 ** Math.min(failures++, 5))
		backoff = Date.now() + delay
		retry = setTimeout(readSoon, delay)
	}
	function dispatch(changes: ChangeSet) {
		if (!changes.empty)
			view.dispatch({
				changes,
				annotations: [Transaction.remote.of(true), Transaction.addToHistory.of(false)],
			})
	}
	async function snapshot() {
		const latest = await actions.refresh()
		if (!available()) return
		if (latest.revision < actions.base().revision) return
		if ((same(actions.base(), actions.form()) && !inflight) || same(latest, actions.form())) {
			pending = ChangeSet.empty(latest.content.length)
			inflight = undefined
			dispatch(difference(view.state.doc.toString(), latest.content))
			actions.commit(latest, plain(latest))
		} else {
			actions.conflict(latest)
		}
	}
	async function integrate(data: NoteUpdates) {
		const base = actions.base()
		if (data.revision < base.revision) return
		if (data.version !== base.collab_version && data.role !== base.role) {
			// A downgraded writer must never retry queued work.
			await snapshot()
			return
		}
		if (data.revision === base.revision && !data.reset) {
			if (inflight) {
				pending = outstanding()
				inflight = undefined
			}
			if (data.version !== base.collab_version || data.segment_count !== base.segment_count)
				actions.commit(
					{
						...base,
						role: data.role,
						member_count: data.member_count,
						shared: data.shared,
						collab_version: data.version,
						segment_count: data.segment_count,
						updated: data.updated,
						transcript_bytes: data.transcript_bytes,
						last_editor: data.last_editor,
					},
					plain(actions.form()),
				)
			return
		}
		const result = merge(base, actions.form(), pending, data, session.user.id!, inflight)
		if (!result) {
			await snapshot()
			return
		}
		// Avoid replacing the editor, its undo history or an active selection.
		dispatch(result.remote)
		inflight = undefined
		pending = result.local
		actions.commit(result.base, result.fields)
	}
	async function pull() {
		if (!visible() || !actions.active()) return
		if (busy || composing()) {
			queued = true
			if (!busy) kick()
			return
		}
		if (backoff > Date.now()) return
		queued = false
		busy = true
		try {
			const { data } = await sdk.noteUpdates({ ...request, query: { since: actions.base().revision } })
			if (!available() || !actions.active()) return
			if (composing()) {
				queued = true
				return
			}
			await integrate(data)
			if (available()) recovered()
		} catch (error) {
			recover(error)
		} finally {
			busy = false
			kick()
		}
	}
	async function save() {
		if (!available() || !actions.active() || !actions.writable()) return
		if (!session.site.online) {
			actions.status('offline')
			return
		}
		if (busy || composing()) {
			// The parent may have fired its last autosave while a read was
			// outstanding. Make sure a final keystroke cannot be stranded.
			clearTimeout(waiting)
			waiting = setTimeout(() => void save(), 175)
			return
		}
		if (inflight) {
			backoff = 0
			await pull()
			return
		}
		const base = actions.base(),
			form = actions.form()
		if (same(base, form)) return
		const sent = prepare(base, form, pending, creationKey())
		inflight = sent
		pending = ChangeSet.empty(sent.fields.content.length)
		busy = true
		actions.saving(true)
		try {
			const { data } = await sdk.noteEdit({ ...request, body: sent.body })
			if (!available()) return
			const fields = plain(actions.form())
			if (fields.title === sent.fields.title) fields.title = data.title
			const account = session.user
			const last_editor = { id: account.id!, name: account.name ?? '', username: account.username ?? '' }
			inflight = undefined
			actions.commit({ ...base, ...data, last_editor, content: sent.fields.content }, fields)
			recovered()
		} catch (error) {
			if (!available()) return
			if (status(error) === 409) {
				queued = true
			} else {
				if ([400, 403, 404, 413, 422].includes(status(error))) {
					pending = outstanding()
					inflight = undefined
				}
				recover(error)
			}
		} finally {
			busy = false
			if (available()) actions.saving(false)
			kick()
		}
	}
	let waiting: ReturnType<typeof setTimeout> | undefined
	function nextBeat(delay: number) {
		clearTimeout(beat)
		if (visible()) beat = setTimeout(() => void pulse(), delay)
	}
	async function pulse() {
		if (heartbeat || !visible()) return
		heartbeat = true
		let delay = 9000
		try {
			const base = actions.base()
			const range = view.state.selection.main
			const show = actions.writable() && view.hasFocus && actions.active() && !inflight && pending.empty
			const { data } = await sdk.notePresence({
				...request,
				body: {
					session: tab,
					revision: base.revision,
					editing: Date.now() - changedAt < 3600 && actions.writable(),
					...(show && { head: range.head, anchor: range.anchor }),
				},
			})
			if (!available()) return
			const current = actions.base()
			if (
				data.version !== current.collab_version ||
				data.revision > current.revision ||
				data.segment_count > current.segment_count ||
				failures > 0
			)
				readSoon()
			const peers = data.peers
			actions.showPeers(peers)
			if (actions.active()) view.dispatch({ effects: paint(peers, current.revision, outstanding()) })
			if (peers.length) delay = 1800
		} catch (error) {
			if (!available()) return
			actions.showPeers([])
			if (accessError(error)) recover(error)
			else readSoon()
		} finally {
			heartbeat = false
			nextBeat(delay)
		}
	}
	function resume() {
		if (!visible()) return
		backoff = 0
		readSoon()
		nextBeat(120)
	}
	session.noteChanges.addEventListener(
		'content',
		() => {
			readSoon()
			if (!heartbeat) nextBeat(300)
		},
		{ signal },
	)
	session.noteChanges.addEventListener('members', resume, { signal })
	document.addEventListener('visibilitychange', resume, { signal })
	window.addEventListener('pageshow', resume, { signal })
	view.contentDOM.addEventListener('compositionend', readSoon, { signal })
	session.site.listen((online) => {
		if (online) resume()
		else {
			actions.showPeers([])
			actions.status('offline')
		}
	}, signal)
	resume()
	return {
		local,
		save,
		readSoon,
		destroy() {
			stopped = true
			life.abort()
			clearTimeout(check)
			clearTimeout(retry)
			clearTimeout(waiting)
			clearTimeout(beat)
			if (!session.signal.aborted && session.site.online)
				void sdk
					.notePresence({
						...request,
						signal: session.signal,
						body: {
							session: tab,
							revision: actions.base().revision,
							leave: true,
						},
					})
					.catch(() => {})
		},
	}
}
