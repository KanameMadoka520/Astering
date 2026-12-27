import { TaskItem, TaskList } from '@tiptap/extension-list'
import { Plugin, PluginKey } from '@tiptap/pm/state'
import { itemId, validTaskId } from './checklist'

// Keep the .81 data-task-id format. A split or paste can duplicate a row,
// which must get a new identity before an edit is persisted.
export const checklist = (zh: boolean) => [
	TaskList,
	TaskItem.extend({
		addAttributes() {
			return {
				...this.parent?.(),
				taskId: {
					default: null,
					parseHTML: (element: HTMLElement) =>
						validTaskId(element.dataset.taskId) ? element.dataset.taskId : itemId(),
					renderHTML: (attrs) => ({ 'data-task-id': attrs.taskId ?? itemId() }),
				},
			}
		},
		addProseMirrorPlugins() {
			return [
				...(this.parent?.() ?? []),
				new Plugin({
					key: new PluginKey('persistentChecklistId'),
					appendTransaction(transactions, _, state) {
						if (!transactions.some((t) => t.docChanged)) return null
						const seen = new Set<string>()
						const tr = state.tr
						state.doc.descendants((node, pos) => {
							if (node.type.name !== 'taskItem') return
							let id = node.attrs.taskId
							if (!validTaskId(id) || seen.has(id)) {
								id = itemId()
								tr.setNodeMarkup(pos, undefined, { ...node.attrs, taskId: id })
							}
							seen.add(id)
						})
						return tr.docChanged ? tr : null
					},
				}),
			]
		},
	}).configure({
		nested: true,
		a11y: {
			checkboxLabel: (node) =>
				(zh ? '清单项 · ' : 'Checklist item · ') +
				(node.textContent.slice(0, 100) || (zh ? '未命名' : 'Untitled')),
		},
	}),
]
