// A native modal escapes its inert board ancestor. When the connection
// drops inside an open editor, keep only the local text area and its
// editor controls available. No other task action may escape the lock.
// Observe direct siblings only, never typed characters or the full document.
export function isolateDraft(drawer: HTMLDialogElement, ended: () => void) {
	if (!drawer.matches('dialog.detail[open]') || document.querySelectorAll('dialog[open]').length !== 1) return
	const region = drawer.querySelector<HTMLElement>(
		':scope > .inside > .content > section[data-local-description]',
	)
	const content = region?.parentElement
	if (!region || !content || !region.querySelector('[contenteditable=true]')) return
	const frozen = new Set<HTMLElement>()
	const protect = () => {
		if (!region.hasAttribute('data-local-description') || !content.contains(region)) {
			ended()
			return
		}
		for (const sibling of content.children) {
			if (sibling === region || !(sibling instanceof HTMLElement) || sibling.inert) continue
			sibling.inert = true
			frozen.add(sibling)
		}
	}
	protect()
	const observer = new MutationObserver(protect)
	observer.observe(content, { childList: true })
	observer.observe(region, { attributeFilter: ['data-local-description'] })
	return () => {
		observer.disconnect()
		for (const node of frozen) node.inert = false
	}
}
