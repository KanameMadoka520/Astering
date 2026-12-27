import DOMPurify from 'dompurify'

const basic = {
	ALLOWED_TAGS:
		'p br em strong i b u s del sub sup code pre ol ul li h1 h2 h3 h4 h5 h6 blockquote a table thead tr td th tbody mark hr'.split(
			' ',
		),
	ALLOWED_ATTR: ['href', 'title', 'colspan', 'rowspan'],
	ALLOW_DATA_ATTR: false,
	ALLOW_ARIA_ATTR: false,
}

export const safeMarkup = (html: string) => DOMPurify.sanitize(html, basic)
const withAttachments = {
	...basic,
	ALLOWED_TAGS: [...basic.ALLOWED_TAGS, 'span'],
	ALLOWED_ATTR: [
		...basic.ALLOWED_ATTR,
		'data-attachment',
		'data-alt',
		'data-type',
		'data-task-id',
		'data-checked',
		'data-member',
		'data-label',
		'data-comment-id',
	],
}
export const taskMarkup = (html: string) => DOMPurify.sanitize(html, withAttachments)
export function fragment(html: string, attachments = false) {
	const root =
		DOMPurify.sanitize(html, { ...(attachments ? withAttachments : basic), RETURN_DOM_FRAGMENT: true }) ??
		document.createDocumentFragment()
	for (const a of root.querySelectorAll<HTMLAnchorElement>('a[href]')) {
		try {
			const u = new URL(a.getAttribute('href')!, location.href)
			if (!['http:', 'https:', 'mailto:'].includes(u.protocol)) a.removeAttribute('href')
			else {
				a.target = '_blank'
				a.rel = 'noopener noreferrer nofollow'
			}
		} catch {
			a.removeAttribute('href')
		}
	}
	return root
}
