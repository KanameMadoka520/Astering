type QuickEntryHost = {
	close: () => void
	resize: (width: number, height: number) => void
	showMainWindow?: () => void
}

export function quickEntryHost() {
	const host = (window as Window & { quickEntry?: QuickEntryHost }).quickEntry
	if (window === window.top && typeof host?.close === 'function' && typeof host.resize === 'function') return host
}
