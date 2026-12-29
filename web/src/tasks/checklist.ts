const items = 'li[data-type="taskItem"]'
const lists = 'ul[data-type="taskList"],ol[data-type="taskList"]'
export const validTaskId = (id: string | undefined): id is string => !!id && /^[a-zA-Z0-9_-]{1,64}$/.test(id)
export function itemId() {
	return Array.from(crypto.getRandomValues(new Uint32Array(3)))
		.map((i) => i.toString(36))
		.join('-')
}
// Process inert template content only. Remove editor controls before mounting
// and rebuild from the state on the LI. Do not copy form attributes to the DOM.
export function normalizeLists(root: DocumentFragment) {
	let blocked = false
	for (const node of root.querySelectorAll<HTMLElement>('[data-type],[data-task-id],[data-checked]')) {
		if (node.matches(lists)) {
			if (node.tagName === 'OL') {
				const ul = root.ownerDocument.createElement('ul')
				ul.dataset.type = 'taskList'
				ul.append(...node.childNodes)
				node.replaceWith(ul)
			}
			continue
		}
		if (
			!node.matches(items) ||
			!node.parentElement?.matches(lists) ||
			!['true', 'false'].includes(node.dataset.checked ?? '')
		) {
			blocked = true
			node.removeAttribute('data-type')
			node.removeAttribute('data-checked')
			node.removeAttribute('data-task-id')
			continue
		}
		if (!validTaskId(node.dataset.taskId)) node.removeAttribute('data-task-id')
		for (const label of node.querySelectorAll(':scope>label')) {
			if (label.textContent?.trim() || label.querySelector('img')) blocked = true
			else label.remove()
		}
		for (const wrap of node.querySelectorAll(':scope>div')) wrap.replaceWith(...wrap.childNodes)
	}
	return blocked
}
function parse(html: string) {
	const template = document.createElement('template')
	template.innerHTML = html
	return template
}
export function toggleItem(html: string, index: number, checked: boolean) {
	const template = parse(html)
	const rows = Array.from(template.content.querySelectorAll<HTMLElement>(items))
	const row = rows[index]
	if (!row || row.dataset.checked !== String(!checked)) return
	// Give older rows persistent IDs during the user's explicit update.
	// Keep the first use of an existing ID even if a copied row repeats it.
	const assigned = new Set(rows.map(({ dataset }) => dataset.taskId).filter(validTaskId))
	const seen = new Set<string>()
	for (const item of rows) {
		let id = item.dataset.taskId
		if (!validTaskId(id) || seen.has(id)) {
			id = itemId()
			while (assigned.has(id)) id = itemId()
			assigned.add(id)
			item.dataset.taskId = id
		}
		seen.add(id)
	}
	row.dataset.checked = String(checked)
	for (const box of row.querySelectorAll(':scope>label>input[type=checkbox]'))
		box.toggleAttribute('checked', checked)
	return template.innerHTML
}
export type Stage = {
	head: string
	items: { text: string; html?: string; index: number; level: number; checked: boolean }[]
}
// Read the inert, already normalized checklist before replacing its images
// and mentions. Keep sublists out of their parent's summary.
export function stages(root: DocumentFragment) {
	const groups: Stage[] = []
	const headings: string[] = []
	let current: Stage | undefined,
		total = 0,
		done = 0
	for (const node of root.querySelectorAll<HTMLElement>('h1,h2,h3,h4,h5,h6,' + items)) {
		if (node.tagName.startsWith('H')) {
			const level = Number(node.tagName[1])
			headings.length = level
			headings[level - 1] = node.textContent?.trim() ?? ''
			current = undefined
			continue
		}
		if (!current) {
			current = { head: headings.filter(Boolean).join(' / '), items: [] }
			groups.push(current)
		}
		const checked = node.dataset.checked === 'true'
		let level = 0
		for (let parent = node.parentElement; parent; parent = parent.parentElement)
			if (parent.matches(items)) level++
		// Traverse only this item's text nodes. Descendant checklists contribute
		// their own rows; cloning the subtree for every level is quadratic.
		let text = '',
			rich = false
		const walker = root.ownerDocument.createTreeWalker(node, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
			acceptNode(child) {
				if (child.nodeType === 3) return NodeFilter.FILTER_ACCEPT
				const el = child as HTMLElement
				if (el.matches('ul,ol,label,script,style,svg')) return NodeFilter.FILTER_REJECT
				if (el.tagName !== 'P') rich = true
				return el.matches('img,mention-user') ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP
			},
		})
		for (let part = walker.nextNode(); part; part = walker.nextNode()) {
			text +=
				part.nodeType === 3
					? part.textContent
					: (part as HTMLElement).getAttribute('alt') || (part as HTMLElement).dataset.label || '▧'
		}
		let html: string | undefined
		if (rich || node.childElementCount > 1) {
			// Exclude only nested lists. Retain all inline formatting and attachment
			// placeholders for the same safe reader as the full description.
			const temp = root.ownerDocument.createElement('template')
			for (const child of node.childNodes) {
				if (child.nodeType === 1 && (child as Element).matches('ul,ol,label')) continue
				temp.content.append(child.cloneNode(true))
			}
			if (temp.content.childElementCount > 1 || rich) html = temp.innerHTML
		}
		current.items.push({ html, text: text.trim(), index: total++, level, checked })
		if (checked) done++
	}
	return { groups, done, total }
}
export function drawBoxes(
	root: DocumentFragment,
	zh: boolean,
	change?: (index: number, value: boolean) => void,
) {
	let index = 0
	const controls: HTMLInputElement[] = []
	for (const node of root.querySelectorAll<HTMLElement>(items)) {
		const box = document.createElement('input')
		const row = index++
		box.type = 'checkbox'
		box.checked = node.dataset.checked === 'true'
		box.disabled = true
		if (change) controls.push(box)
		box.setAttribute(
			'aria-label',
			(zh ? '清单项 ' : 'Checklist item ') +
				(row + 1) +
				' · ' +
				(node.textContent ?? '').trim().slice(0, 100),
		)
		box.onchange = () => {
			const checked = box.checked
			box.checked = !checked
			change?.(row, checked)
		}
		node.prepend(box)
	}
	return controls
}
