export function followLink(event: MouseEvent, navigate: () => void) {
	if (
		event.defaultPrevented ||
		event.button !== 0 ||
		event.altKey ||
		event.shiftKey ||
		event.metaKey ||
		event.ctrlKey
	)
		return
	event.preventDefault()
	navigate()
}
