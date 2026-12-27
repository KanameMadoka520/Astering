export type Property = 'priority' | 'color' | 'due' | 'reminder'
export type Control =
	'toggle' | 'favorite' | 'people' | 'labels' | 'describe' | 'attach' | 'link' | 'move' | 'delete'
export type TaskKey = Property | Control | 'help' | 'project' | 'copy' | 'url'

const hotkeys: Record<string, TaskKey> = {
	u: 'project',
	t: 'toggle',
	s: 'favorite',
	l: 'labels',
	p: 'priority',
	c: 'color',
	a: 'people',
	f: 'attach',
	r: 'link',
	m: 'move',
	d: 'due',
	e: 'describe',
	'.': 'copy',
}
type Input = Pick<
	KeyboardEvent,
	| 'key'
	| 'altKey'
	| 'ctrlKey'
	| 'metaKey'
	| 'shiftKey'
	| 'repeat'
	| 'isComposing'
	| 'keyCode'
	| 'defaultPrevented'
>

export function command(e: Input, apple: boolean): TaskKey | undefined {
	if (e.defaultPrevented || e.repeat || e.isComposing || e.keyCode === 229) return
	const key = e.key.toLowerCase()
	if (e.ctrlKey !== e.metaKey && !e.altKey && !e.shiftKey && key === '.') return 'url'
	if (e.ctrlKey || e.metaKey) return
	if (key === '?' && !e.altKey) return 'help'
	if (key === 'r' && (apple ? e.shiftKey && !e.altKey : e.altKey && !e.shiftKey)) return 'reminder'
	if (e.shiftKey || e.altKey) return
	if (key === (apple ? 'backspace' : 'delete')) return 'delete'
	if (Object.hasOwn(hotkeys, key)) return hotkeys[key]
}

// Bind only actual component controls. User-authored HTML cannot register an
// action by adding a class, data attribute, aria label or CSS selector.
const controls = new WeakMap<HTMLButtonElement, Control>()
export const shortcut = (key: Control) => (node: HTMLButtonElement) => {
	controls.set(node, key)
	return () => {
		controls.delete(node)
	}
}

export function buttonFor(dialog: HTMLDialogElement, command: Control) {
	for (const node of dialog.querySelectorAll('button')) {
		if (
			controls.get(node) === command &&
			node.closest('dialog') === dialog &&
			!node.disabled &&
			node.getAttribute('aria-disabled') !== 'true'
		)
			return node
	}
}

export function copyTask(
	task: { identifier?: string; index?: number; id: number; title?: string },
	part: number,
	origin: string,
) {
	const url = origin + '/tasks/' + task.id
	if (!part) return url
	const id = task.identifier || '#' + (task.index || task.id)
	return [id, task.title ?? '', url].slice(0, part).join(' - ')
}
