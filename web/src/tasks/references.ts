import { Extension, Node } from '@tiptap/core'

// Parsing only accepts the private marker produced in inert template content.
// User-authored spans never become notifications as a result of a normal edit.
export const member = Node.create({
	name: 'projectMember',
	group: 'inline',
	inline: true,
	atom: true,
	selectable: true,
	addAttributes() {
		return {
			id: { default: null, parseHTML: (el) => el.dataset.member },
			label: { default: '', parseHTML: (el) => el.dataset.label },
		}
	},
	parseHTML() {
		return [{ tag: 'span[data-member]' }]
	},
	renderHTML({ node }) {
		return ['mention-user', { 'data-id': node.attrs.id, 'data-label': node.attrs.label }]
	},
	renderText({ node }) {
		return '@' + node.attrs.id
	},
	addNodeView() {
		return ({ node }) => {
			const dom = document.createElement('span')
			dom.contentEditable = 'false'
			dom.textContent = '@' + node.attrs.id
			dom.title = node.attrs.label || node.attrs.id
			dom.className = 'member'
			return { dom }
		}
	},
})
export const quoted = Extension.create({
	name: 'quoteReference',
	addGlobalAttributes() {
		return [
			{
				types: ['blockquote'],
				attributes: {
					commentId: {
						default: null,
						parseHTML: (el) =>
							/^[1-9]\d*$/.test(el.dataset.commentId ?? '') &&
							Number.isSafeInteger(Number(el.dataset.commentId))
								? el.dataset.commentId
								: null,
						renderHTML: (attrs) => (attrs.commentId ? { 'data-comment-id': attrs.commentId } : {}),
					},
				},
			},
		]
	},
})
