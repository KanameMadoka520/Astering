import { Marked } from 'marked'
import DOMPurify from 'dompurify'
import { safeLink } from './format'

const md = new Marked({
	async: false,
	gfm: true,
	renderer: {
		// Drop raw markup and all external media before constructing any DOM.
		html() {
			return ''
		},
		image() {
			return ''
		},
	},
})
const tags = [
	'a',
	'p',
	'em',
	'strong',
	'del',
	'code',
	'pre',
	'blockquote',
	'ul',
	'ol',
	'li',
	'h1',
	'h2',
	'h3',
	'h4',
	'h5',
	'h6',
	'table',
	'thead',
	'tbody',
	'th',
	'tr',
	'td',
	'br',
	'hr',
]
export function render(text: string) {
	const fragment = DOMPurify.sanitize(md.parse(text, { async: false }), {
		ALLOWED_TAGS: tags,
		ALLOWED_ATTR: ['href', 'title', 'start'],
		ALLOW_DATA_ATTR: false,
		ALLOW_ARIA_ATTR: false,
		RETURN_DOM_FRAGMENT: true,
	})
	if (!fragment) return document.createDocumentFragment()
	for (const a of fragment.querySelectorAll('a')) {
		const url = safeLink(a.getAttribute('href') ?? '')
		if (!url) {
			a.replaceWith(a.textContent ?? '')
			continue
		}
		a.href = url.href
		if (url.origin !== location.origin) {
			a.target = '_blank'
			a.rel = 'noopener noreferrer'
		}
	}
	return fragment
}
