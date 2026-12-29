export function modal(dialog: HTMLDialogElement) {
	dialog.showModal()
	return () => dialog.close()
}

export function closeModal({ currentTarget }: Event, done: () => void) {
	// Native focus restoration requires that the dialog still be connected.
	if (currentTarget instanceof HTMLElement) currentTarget.closest('dialog')?.close()
	done()
}
