import { tick } from 'svelte'

type Draft = { readonly text: string; readonly voiceRevision: number }
type Position = {
	start: number
	end: number
	direction: HTMLTextAreaElement['selectionDirection']
	scroll: number
	voiceRevision: number
}

// The draft object already belongs to one session and conversation.
const positions = new WeakMap<Draft, Position>()

export function showDraftEnd(node: HTMLTextAreaElement) {
	const end = node.value.length
	node.setSelectionRange(end, end)
	node.scrollTop = node.scrollHeight
}

export function retainComposerPosition(node: HTMLTextAreaElement, draft: Draft) {
	const prior = positions.get(draft)
	let attached = true
	let scroll = prior?.scroll ?? 0
	function rememberScroll() {
		if (node.clientHeight) scroll = node.scrollTop
	}
	node.addEventListener('scroll', rememberScroll)
	void tick().then(() => {
		if (!attached || !node.value) return
		if ((prior?.voiceRevision ?? 0) !== draft.voiceRevision) showDraftEnd(node)
		else if (prior) {
			node.setSelectionRange(prior.start, prior.end, prior.direction)
			node.scrollTop = prior.scroll
		}
		rememberScroll()
	})
	return () => {
		attached = false
		node.removeEventListener('scroll', rememberScroll)
		if (!draft.text) positions.delete(draft)
		else if (node.value === draft.text) {
			// A detached or hidden textarea can no longer report its layout.
			rememberScroll()
			positions.set(draft, {
				start: node.selectionStart,
				end: node.selectionEnd,
				direction: node.selectionDirection,
				scroll,
				voiceRevision: draft.voiceRevision,
			})
		}
	}
}
