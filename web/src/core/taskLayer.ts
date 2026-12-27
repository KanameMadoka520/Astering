// A task uses showModal(): z-index cannot make an outside control interactive.
// Move the existing node, preserving media and draft state. Confirmation and
// approval dialogs always stay above it. Observe only until the drawer mounts.
export function joinTaskLayer(node: HTMLElement, home: HTMLElement, toolbar = false) {
	const lifetime = new AbortController()
	const watcher = new MutationObserver(move)
	function move() {
		const detail = document.querySelector<HTMLDialogElement>('dialog.detail[open]')
		if (!detail) return
		watcher.disconnect()
		const host = toolbar ? detail.querySelector(':scope > .inside > header') : null
		;(host ?? detail).append(node)
		detail.addEventListener('close', restore, { once: true, signal: lifetime.signal })
	}
	function restore() {
		if (node.parentElement && node.parentElement !== home) home.append(node)
	}
	watcher.observe(document.body, {
		subtree: true,
		childList: true,
		attributes: true,
		attributeFilter: ['open'],
	})
	move()
	return () => {
		watcher.disconnect()
		lifetime.abort()
		restore()
	}
}
