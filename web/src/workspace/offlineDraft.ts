// A native modal escapes its inert board ancestor. When the connection
// drops inside an open editor, keep only the local text area and its
// editor controls available. No other task action may escape the lock.
// Layout sections can be nested. Observe direct siblings along the path
// to the drawer content, never typed characters or the full document.
export function isolateDraft(drawer: HTMLDialogElement, ended: () => void) {
	if (!drawer.matches('dialog.detail[open]') || document.querySelectorAll('dialog[open]').length !== 1) return
	const content = drawer.querySelector<HTMLElement>(':scope > .inside > .content')
	const region = content?.querySelector<HTMLElement>('section[data-local-description]')
	if (!content || !region?.querySelector('[contenteditable=true]') || region.closest('dialog') !== drawer)
		return
	const path = new Map<HTMLElement, HTMLElement>()
	for (let branch = region; branch !== content;) {
		const parent = branch.parentElement
		if (!parent) return
		path.set(parent, branch)
		branch = parent
	}
	const frozen = new Set<HTMLElement>()
	const protect = () => {
		if (!region.hasAttribute('data-local-description')) return ended()
		for (const [parent, branch] of path) {
			if (branch.parentElement !== parent) return ended()
			for (const sibling of parent.children) {
				if (sibling === branch || !(sibling instanceof HTMLElement) || sibling.inert) continue
				sibling.inert = true
				frozen.add(sibling)
			}
		}
	}
	protect()
	const observer = new MutationObserver(protect)
	for (const parent of path.keys()) observer.observe(parent, { childList: true })
	observer.observe(region, { attributeFilter: ['data-local-description'] })
	return () => {
		observer.disconnect()
		for (const node of frozen) node.inert = false
	}
}
