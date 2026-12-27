import { blocks, render } from './markdown'

// A model can keep an unfinished list, paragraph or table row open indefinitely.
// Put a ceiling on work for that tail. At completion we always parse the whole
// document once to resolve distant references, nested lists and setext headings.
export const TAIL_LIMIT = 8192

function compatible(a: ChildNode, b: ChildNode) {
	if (a.nodeType === Node.TEXT_NODE) return b.nodeType === a.nodeType
	return (
		a instanceof Element &&
		b instanceof Element &&
		a.localName === b.localName &&
		a.attributes.length === b.attributes.length &&
		Array.from(a.attributes).every((attr) => b.getAttribute(attr.name) === attr.value)
	)
}

// Only pass fragments from markdown.ts. Preserve the identity of unchanged DOM,
// including a reader's selection and scroll offsets in a wide table or code block.
function sync(parent: Node, fresh: Node, after: ChildNode | null = null, trim = true) {
	let cursor = after ? after.nextSibling : parent.firstChild
	let previous = after
	let node = fresh.firstChild
	while (node) {
		const next = node.nextSibling
		const old = cursor
		cursor = old?.nextSibling ?? null
		if (!old || !compatible(old, node)) {
			if (old) old.replaceWith(node)
			else parent.appendChild(node)
			previous = node
		} else {
			previous = old
			if (old instanceof Text && node instanceof Text) {
				if (old.data !== node.data) {
					if (node.data.startsWith(old.data)) old.appendData(node.data.slice(old.length))
					else old.data = node.data
				}
			} else if (!old.isEqualNode(node)) sync(old, node)
		}
		node = next
	}
	if (trim) {
		while (cursor) {
			const next = cursor.nextSibling
			cursor.remove()
			cursor = next
		}
	}
	return previous
}

type Block =
	| { type: 'table'; header: string; body: HTMLElement }
	| { type: 'fence'; stop: RegExp; node: Text; lineStart: boolean }
	| { type: 'plain'; node: Text }

// Only the unambiguous forms have fast paths. Other forms stay in the
// bounded Marked lexer, e.g. indented code blocks and tables inside lists.
export function openFence(raw: string) {
	const begin = /^(`{3,}|~{3,})[^\n]*\n/.exec(raw)
	if (!begin || !raw.endsWith('\n')) return
	const stop = new RegExp('^ {0,3}' + begin[1][0] + '{' + begin[1].length + ',}[ \\t]*$', 'm')
	if (!stop.test(raw.slice(begin[0].length))) return stop
}

export function headerOf(raw: string) {
	if (!raw.startsWith('|') || !raw.endsWith('\n')) return
	const end = raw.indexOf('\n', raw.indexOf('\n') + 1)
	if (end > 0) return raw.slice(0, end + 1)
}

export class MarkdownTape {
	private previous = ''
	private pending = ''
	private offset = 0
	private anchor: ChildNode | null = null
	private block?: Block

	constructor(private host: HTMLElement) {}

	update(text: string, streaming: boolean) {
		if (!streaming || !text.startsWith(this.previous)) {
			this.previous = this.pending = ''
			this.anchor = null
			this.block = undefined
		}
		const prior = this.previous
		this.previous = streaming ? text : ''
		this.offset = 0
		try {
			if (!text) this.host.replaceChildren()
			else if (!streaming) sync(this.host, render(text))
			else if (text.length !== prior.length) {
				// Normalize only arriving text, including CRLF split over two frames.
				const skip = prior.endsWith('\r') && text[prior.length] === '\n' ? 1 : 0
				const chunk = text.slice(prior.length + skip)
				this.pending += chunk.length > TAIL_LIMIT ? chunk : chunk.replace(/\r\n?/g, '\n')
				this.delta()
				this.pending = this.pending.slice(this.offset)
			}
		} catch {
			// A parse failure cannot allow raw input through the HTML sink.
			this.offset = 0
			this.anchor = null
			this.pending = text
			this.plain()
			this.pending = ''
		}
	}

	private plain() {
		const span = document.createElement('span')
		span.style.whiteSpace = 'pre-wrap'
		const node = document.createTextNode(this.pending.slice(this.offset))
		span.append(node)
		if (this.anchor) {
			while (this.anchor.nextSibling) this.anchor.nextSibling.remove()
		} else this.host.replaceChildren()
		this.host.append(span)
		this.offset = this.pending.length
		this.block = { type: 'plain', node }
	}

	// Return true if a block is still open. A possible closing delimiter or
	// incomplete table row is reconsidered on the next delta.
	private extend(tail: string) {
		const block = this.block
		if (!block) return false
		if (block.type === 'plain') {
			block.node.appendData(tail)
			this.offset += tail.length
			return true
		}
		if (tail.length > TAIL_LIMIT) return false
		const end = tail.lastIndexOf('\n') + 1
		const lines = tail.slice(0, end)
		if (block.type === 'fence') {
			const skip = block.lineStart ? 0 : lines.indexOf('\n') + 1
			const stop = block.stop.exec(lines.slice(skip))
			if (stop) {
				block.node.appendData(lines.slice(0, skip + stop.index))
				this.offset += skip + stop.index + stop[0].length
				return false
			}
			const pending = tail.slice(end)
			const mayClose = (block.lineStart || end > 0) && /^ {0,3}[`~]*[ \t]*$/.test(pending)
			const chunk = mayClose ? lines : tail
			if (chunk) {
				block.node.appendData(chunk)
				this.offset += chunk.length
				block.lineStart = chunk.endsWith('\n')
			}
			return true
		}
		if (tail[0] !== '|') return false
		const next = lines.indexOf('\n\n')
		const rows = next === -1 ? lines : lines.slice(0, next + 1)
		if (rows && !/\n[^|]/.test(rows)) {
			const body = render(block.header + rows).querySelector('tbody')
			if (!body) return false
			block.body.append(...Array.from(body.childNodes))
			this.offset += rows.length
		} else if (rows) return false
		return next === -1
	}

	private delta() {
		if (this.offset === this.pending.length) return
		if (this.extend(this.pending.slice(this.offset))) return
		this.block = undefined
		const tail = this.pending.slice(this.offset)
		if (tail.length > TAIL_LIMIT) {
			this.plain()
			return
		}
		const tokens = blocks(tail)
		if (tokens.map((t) => t.raw).join('') !== tail) {
			this.plain()
			return
		}
		let last = tokens.length - 1
		while (last >= 0 && tokens[last].type === 'space') last--
		if (last > 0) {
			const done = tokens.slice(0, last)
			this.anchor = sync(this.host, render(done), this.anchor, false)
			for (const t of done) this.offset += t.raw.length
		}
		const end = sync(this.host, render(tokens.slice(Math.max(0, last))), this.anchor)
		const pending = tokens[last]
		const element = this.host.lastElementChild
		if (last < 0 || !element || last !== tokens.length - 1) return
		if (pending.type === 'table' && element.localName === 'table') {
			const body = element.querySelector('tbody')
			const header = headerOf(pending.raw)
			if (body && header) this.block = { type: 'table', header, body }
		}
		if (pending.type === 'code' && element.localName === 'pre') {
			const code = element.querySelector('code')
			const stop = openFence(pending.raw)
			if (stop && code) {
				// Marked adds one synthetic newline to a fence with no content.
				const node = document.createTextNode(pending.raw.slice(pending.raw.indexOf('\n') + 1))
				code.replaceChildren(node)
				this.block = { type: 'fence', node, stop, lineStart: true }
			}
		}
		if (this.block) {
			this.offset = this.pending.length
			this.anchor = end
		}
	}
}
