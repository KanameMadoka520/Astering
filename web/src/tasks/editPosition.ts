import type { Editor } from '@tiptap/core'

const blocks = 'p,h1,h2,h3,h4,h5,h6,pre'

// The reader and TipTap have different DOM trees, including inline marks.
// Remember a text offset in a matching block, never a detached range.
export function editPosition(event: MouseEvent) {
	const element = event.target
	if (!(element instanceof HTMLElement) || event.button || event.defaultPrevented) return
	if (element.closest('button,a,input,label,img,[role="button"],.task-image')) return
	const root = element.closest('.task-body')
	const block = element.closest(blocks)
	if (!root || !block || !root.contains(block)) return
	const { clientX: x, clientY: y } = event
	const caret = document.caretPositionFromPoint?.(x, y)
	const legacy = caret ? null : document.caretRangeFromPoint?.(x, y)
	const node = caret?.offsetNode ?? legacy?.startContainer
	const point = caret?.offset ?? legacy?.startOffset
	if (!node || !block.contains(node) || point === undefined) return
	const range = document.createRange()
	range.selectNodeContents(block)
	range.setEnd(node, point)
	const offset = range.toString().length
	// At a mark boundary the browser may report either the previous
	// text node's end or the clicked run's start.
	range.setEnd(element, 0)
	const leading = offset === range.toString().length
	const text = block.textContent
	if (!text) return
	const matches = (container: Element) =>
		Array.from(container.querySelectorAll(blocks)).filter((n) => n.textContent === text)
	const index = matches(root).indexOf(block)
	const top = block.getBoundingClientRect().top
	return (editor: Editor) => {
		const { view } = editor
		const active = matches(view.dom)[index]
		if (!active) return
		const walker = document.createTreeWalker(active, NodeFilter.SHOW_TEXT)
		let remaining = offset
		while (walker.nextNode()) {
			const part = walker.currentNode
			const size = part.textContent?.length ?? 0
			if (remaining > size) {
				remaining -= size
				continue
			}
			const pos = view.posAtDOM(part, remaining)
			editor.commands.setTextSelection(pos)
			if (leading) {
				const marks = editor.state.doc.resolve(pos).nodeAfter?.marks
				if (marks) view.dispatch(editor.state.tr.setStoredMarks(marks))
			}
			view.focus()
			const caret = view.coordsAtPos(pos)
			const rect = view.dom.getBoundingClientRect()
			// First keep the insertion point visible inside the bounded editor.
			// Then compensate for the toolbar and new paragraph spacing.
			view.dom.scrollTop += (caret.top + caret.bottom - rect.top - rect.bottom) / 2
			let panel = view.dom.parentElement
			while (panel && !/^(auto|scroll)$/.test(getComputedStyle(panel).overflowY)) panel = panel.parentElement
			if (panel) panel.scrollTop += active.getBoundingClientRect().top - top
			return
		}
	}
}
