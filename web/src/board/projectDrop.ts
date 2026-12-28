import type { BoardModel } from './model.svelte'
import type { Card } from './hierarchy'

type Intent = { task: number; project: number; destination: number; entry: unknown }
const pending = new WeakMap<BoardModel, Intent>()
const highlights = new WeakMap<BoardModel, HTMLElement>()

function target(task: Card, x: number, y: number) {
	const link = document.elementFromPoint(x, y)?.closest<HTMLElement>('#rail.expanded [data-project-drop]')
	if (link && Number(link.dataset.projectDrop) !== task.project_id) return link
}

export function clearProject(board: BoardModel) {
	highlights.get(board)?.removeAttribute('data-dropping')
	highlights.delete(board)
}

export function highlightProject(board: BoardModel, task: Card, x: number, y: number) {
	const link = target(task, x, y)
	if (highlights.get(board) !== link) {
		clearProject(board)
		if (link) {
			link.dataset.dropping = ''
			highlights.set(board, link)
		}
	}
}

// A drop only opens the existing confirmation. Recheck the authorized task
// detail and the latest destination catalog before enabling a write.
export function dropProject(board: BoardModel, task: Card, x: number, y: number) {
	const destination = Number(target(task, x, y)?.dataset.projectDrop)
	if (
		!Number.isSafeInteger(destination) ||
		destination <= 0 ||
		!task.project_id ||
		!board.props.session ||
		board.props.session.guest ||
		board.closed ||
		board.mask ||
		!board.editable(task) ||
		board.pending.size ||
		board.drafts.has(task.id) ||
		board.props.clean?.() === false
	)
		return
	const lane = board.lanes[0]
	if (!lane) return
	board.open(lane, task)
	if (new URL(location.href).searchParams.get('task') === String(task.id)) {
		pending.set(board, { task: task.id, project: task.project_id, destination, entry: history.state })
	}
}

export function takeProject(board: BoardModel, task: Card) {
	const intent = pending.get(board)
	pending.delete(board)
	if (
		!intent ||
		intent.entry !== history.state ||
		intent.task !== task.id ||
		intent.project !== task.project_id ||
		board.props.selection !== task.id ||
		!board.editableDetail(task)
	)
		return
	return intent.destination
}
