import { maxPhotoBytes } from '../core/cameraPhoto'
const maxBytes = 32 * 1024 * 1024
export const limit = 16
export const convertible = (f: File) => /^image\/(jpeg|png|bmp)$/i.test(f.type)

export type Phase =
	'ready' | 'invalid' | 'preparing' | 'sending' | 'confirming' | 'done' | 'stopped' | 'failed'
export interface Item {
	file: File
	phase: Phase
	loaded: number
	total: number
	rate: number
	issue: string
	converted?: string
	conversionFailed?: boolean
}
export function batch(files: File[]): Item[] {
	return files.map((file) => ({
		file,
		phase:
			file.size && file.size <= (/^image\//i.test(file.type) ? maxPhotoBytes : maxBytes)
				? 'ready'
				: 'invalid',
		loaded: 0,
		total: file.size,
		rate: 0,
		issue: '',
	}))
}
export function progress(row: Item, elapsed: number, loaded: number, total?: number) {
	if (row.phase !== 'sending' || loaded < row.loaded) return
	row.total = total || 0
	row.loaded = loaded
	row.rate = elapsed > 0 ? Math.round((loaded * 1000) / elapsed) : 0
	if (total && loaded >= total) row.phase = 'confirming'
}

// Bind only to the active chat pane. Text, links and edits in other
// dialogs retain the browser's normal behavior.
export function listen(node: HTMLElement, add: (files: File[]) => void, active: (flag: boolean) => void) {
	const c = new AbortController(),
		opts = { signal: c.signal }
	let depth = 0
	const has = (e: DragEvent) => !!e.dataTransfer?.types.includes('Files')
	const reset = () => {
		depth = 0
		active(false)
	}
	node.addEventListener(
		'paste',
		(e: ClipboardEvent) => {
			if (
				!(e.target instanceof HTMLTextAreaElement) ||
				!e.target.closest('.ar-composer') ||
				!e.clipboardData?.files.length
			)
				return
			e.preventDefault()
			add(Array.from(e.clipboardData.files))
		},
		opts,
	)
	node.addEventListener(
		'dragenter',
		(e: DragEvent) => {
			if (!has(e)) return
			e.preventDefault()
			if (!depth++) active(true)
		},
		opts,
	)
	node.addEventListener(
		'dragover',
		(e: DragEvent) => {
			if (!has(e)) return
			e.preventDefault()
			if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy'
		},
		opts,
	)
	node.addEventListener(
		'dragleave',
		(e: DragEvent) => {
			if (has(e) && --depth <= 0) reset()
		},
		opts,
	)
	node.addEventListener(
		'drop',
		(e: DragEvent) => {
			reset()
			if (!has(e)) return
			e.preventDefault()
			add(Array.from(e.dataTransfer?.files ?? []))
		},
		opts,
	)
	window.addEventListener('dragend', reset, opts)
	window.addEventListener('blur', reset, opts)
	return () => c.abort()
}
