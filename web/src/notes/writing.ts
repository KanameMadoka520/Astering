// The server serializes commits by revision. Offsets, selection mapping and
// concurrent insert ordering use the same UTF-16 units as CodeMirror.
import { ChangeSet, Text as Document } from '@codemirror/state'
import type { NoteDelta, NotePatch, NoteSplice, NoteUpdates } from '@sdk/types.gen'
import { plain, type Article, type Text } from './model'

function cutPair(value: string, offset: number) {
	return (
		offset > 0 &&
		offset < value.length &&
		/[\uD800-\uDBFF]/.test(value[offset - 1]) &&
		/[\uDC00-\uDFFF]/.test(value[offset])
	)
}
export function difference(left: string, right: string) {
	if (left === right) return ChangeSet.empty(left.length)
	let start = 0,
		end = left.length,
		stop = right.length
	while (start < end && start < stop && left[start] === right[start]) start++
	if (cutPair(left, start) || cutPair(right, start)) start--
	while (end > start && stop > start && left[end - 1] === right[stop - 1]) {
		end--
		stop--
	}
	if (cutPair(left, end) || cutPair(right, stop)) {
		end++
		stop++
	}
	return ChangeSet.of({ from: start, to: end, insert: right.slice(start, stop) }, left.length, '\n')
}

export function slices(changes: ChangeSet) {
	const list: NoteSplice[] = []
	changes.iterChanges((from, to, _start, _end, insert) => list.push({ from, to, insert: insert.toString() }))
	return list
}

export type Sent = { body: NotePatch; fields: Text; ops: ChangeSet }
export function prepare(base: Article, form: Text, ops: ChangeSet, id: string): Sent {
	let changes = slices(ops)
	if (changes.length > 4096) {
		ops = difference(base.content, form.content)
		changes = slices(ops)
	}
	return {
		body: {
			client_id: id,
			expected_revision: base.revision,
			changes,
			...(form.title !== base.title && { title: form.title.trim() }),
			...(form.pinned !== base.pinned && { pinned: form.pinned }),
		},
		fields: plain(form),
		ops,
	}
}

function operation(delta: NoteDelta, length: number) {
	return ChangeSet.of(delta.append ? { from: length, insert: delta.append } : delta.changes, length, '\n')
}

// Non-overlapping edits commute. Inserting at the same boundary is safe
// (the earlier commit goes first). Replacing a selection someone else
// modified needs the writer's decision, not a silent last-writer win.
function overlaps(a: ChangeSet, b: ChangeSet) {
	if (a.empty || b.empty) return false
	const left: [number, number][] = []
	a.iterChangedRanges((from, to) => left.push([from, to]))
	let i = 0,
		conflict = false
	b.iterChangedRanges((from, to) => {
		while (i < left.length && left[i][1] <= from) i++
		if (i < left.length && left[i][0] < to) conflict = true
	})
	return conflict
}

export interface Merge {
	base: Article
	fields: Text
	local: ChangeSet
	remote: ChangeSet
}
export function merge(
	base: Article,
	form: Text,
	tail: ChangeSet,
	update: NoteUpdates,
	actor: number,
	sent?: Sent,
): Merge | undefined {
	if (update.reset || update.revision !== base.revision + update.changes.length) return
	const first = update.changes[0]
	const acknowledged = !!sent && first?.author_id === actor && first.client_id === sent.body.client_id
	let local = sent && !acknowledged ? sent.ops.compose(tail) : tail
	let remote = ChangeSet.empty(form.content.length)
	let doc = Document.of(base.content.split('\n'))
	let { title, pinned, revision } = base
	const fields = plain(form)
	for (const change of update.changes) {
		if (change.revision !== ++revision) return
		const next = operation(change, doc.length)
		if (change === first && acknowledged && sent) {
			if (fields.title === sent.fields.title) fields.title = sent.fields.title.trim()
		} else {
			if (overlaps(local, next)) return
			if (change.title !== undefined && change.title !== title) {
				if (fields.title !== title && fields.title.trim() !== change.title) return
				fields.title = change.title
			}
			if (change.pinned !== undefined) fields.pinned = change.pinned
			remote = remote.compose(next.map(local, true))
			local = local.map(next)
		}
		title = change.title ?? title
		pinned = change.pinned ?? pinned
		doc = next.apply(doc)
	}
	if (local.length !== doc.length || remote.newLength !== local.newLength) return
	const confirmed = doc.toString()
	fields.content = local.empty ? confirmed : local.apply(doc).toString()
	return {
		base: {
			...base,
			title,
			pinned,
			revision,
			content: confirmed,
			role: update.role,
			shared: update.shared,
			member_count: update.member_count,
			collab_version: update.version,
			updated: update.updated,
			last_editor: update.last_editor,
			segment_count: update.segment_count,
			transcript_bytes: update.transcript_bytes,
			content_bytes: update.content_bytes,
			excerpt: update.excerpt,
		},
		fields,
		local,
		remote,
	}
}
