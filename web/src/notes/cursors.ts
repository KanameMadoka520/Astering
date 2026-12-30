import type { NotePeer } from '@sdk/types.gen'
import { StateEffect, StateField, type Range, type ChangeSet } from '@codemirror/state'
import { EditorView, Decoration, WidgetType, type DecorationSet } from '@codemirror/view'

const update = StateEffect.define<DecorationSet>()
export const markers = StateField.define<DecorationSet>({
	create: () => Decoration.none,
	update(value, tx) {
		for (const effect of tx.effects) if (effect.is(update)) return effect.value
		return value.map(tx.changes)
	},
	provide: (field) => EditorView.decorations.from(field),
})

class Caret extends WidgetType {
	constructor(
		readonly label: string,
		readonly id: number,
		readonly active: boolean,
	) {
		super()
	}
	eq(other: Caret) {
		return this.label === other.label && this.id === other.id && this.active === other.active
	}
	toDOM() {
		const mark = document.createElement('span')
		mark.className = 'remote-caret ink-' + (this.id % 5) + (this.active ? ' typing' : '')
		mark.setAttribute('aria-hidden', 'true')
		mark.title = this.label
		return mark
	}
}

export function paint(peers: NotePeer[], revision: number, local: ChangeSet) {
	const list: Range<Decoration>[] = []
	for (const peer of peers) {
		const { user, anchor, head } = peer
		if (
			peer.revision !== revision ||
			head === undefined ||
			anchor === undefined ||
			head > local.length ||
			anchor > local.length ||
			head < 0 ||
			anchor < 0
		)
			continue
		const start = local.mapPos(anchor),
			end = local.mapPos(head)
		if (start !== end)
			list.push(
				Decoration.mark({
					class: 'remote-range ink-' + (user.id % 5),
				}).range(Math.min(start, end), Math.max(start, end)),
			)
		const label = (user.name || user.username || '#' + user.id).slice(0, 60)
		list.push(Decoration.widget({ widget: new Caret(label, user.id, peer.editing), side: -1 }).range(end))
	}
	return update.of(Decoration.set(list, true))
}
