import { marked } from 'marked'
import DOMPurify from 'dompurify'
import type { Lang } from '../board/types'
import { display, type Publication } from './model'
import { embeddedImage, remoteImage, imageLimit } from './images'

const tags =
	'article section div header footer main span p h1 h2 h3 h4 h5 h6 strong b em i u s del mark blockquote code pre hr br ol ul li dl dt dd figure figcaption img table caption thead tbody tfoot tr th td style details summary time sup sub kbd small bdi ruby rp rt abbr'.split(
		' ',
	)
const attrs =
	'lang dir title class id style alt width height colspan rowspan open start datetime data-slot'.split(' ')
const csp =
	"default-src 'none'; script-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; base-uri 'none'; form-action 'none'; frame-src 'none'; connect-src 'none'"
const css = `
body{margin:clamp(12px,4vw,36px);font:1rem/1.65 system-ui,sans-serif;overflow-wrap:anywhere}
img{max-width:100%;height:auto}
figure{margin:1rem 0}figure img{display:block}figcaption{margin-top:.35em;font-size:.9em}
.showcase-image-note{display:inline-block;box-sizing:border-box;max-width:100%;padding:.4em .65em;border-inline-start:2px solid GrayText;color:CanvasText;background:Canvas}
table{border-collapse:collapse}th,td{border:1px solid GrayText;padding:6px}
pre{white-space:pre-wrap}blockquote{padding-left:12px;border-left:3px solid GrayText;margin-inline:0}
hr{border:none;border-top:1px solid GrayText}li{margin-block:4px} h1,h2,h3{line-height:1.28}
`
// Parse into a template's inert document. Strip all original request-bearing
// attributes there, before the second pass with DOMPurify. No live DOM nodes.
export function prepare(page: Publication, lang: Lang) {
	const content = page.content ?? ''
	const template = document.createElement('template')
	template.innerHTML = page.format === 'html' ? content : marked.parse(content, { async: false })
	const doc = template.content.ownerDocument
	const root = doc.createElement('article')
	root.append(template.content)
	const urls: string[] = []
	root
		.querySelectorAll('svg,math,noscript,script,iframe,object,embed,base,meta,link,template,video,audio,form')
		.forEach((el) => el.remove())
	for (const node of root.querySelectorAll('*')) {
		const src = node.localName === 'img' ? node.getAttribute('src') : null
		for (const a of Array.from(node.attributes))
			if (a.name === 'data-slot' || !attrs.includes(a.name)) node.removeAttributeNode(a)
		if (!src) continue
		const safe = embeddedImage(src) ? src : remoteImage(src, location.hostname)
		if (!safe) continue
		let slot = urls.indexOf(safe)
		if (slot === -1) slot = urls.push(safe) - 1
		node.setAttribute('data-slot', String(slot))
	}
	DOMPurify.sanitize(root, {
		IN_PLACE: true,
		ALLOWED_TAGS: tags,
		ALLOWED_ATTR: attrs,
		ALLOW_DATA_ATTR: false,
		ALLOW_ARIA_ATTR: false,
		SANITIZE_NAMED_PROPS: true,
	})
	const date = display(lang)
	let rows = 0
	const replacements = {
		schedule: () =>
			page.events.map((row) => [date.text(row), row.title, row.project].filter(Boolean).join(' · ')),
		availability: () => page.free.map((row) => date.text(row)),
		projects: () => page.projects,
	}
	const walk = doc.createTreeWalker(root, NodeFilter.SHOW_TEXT)
	const nodes: Text[] = []
	while (walk.nextNode()) {
		const t = walk.currentNode as Text
		if (!t.parentElement?.closest('style,code,pre') && t.data.includes('{{')) nodes.push(t)
	}
	for (const t of nodes) {
		const parts = t.data.split(/(\{\{(?:projects|schedule|availability)\}\})/g)
		if (parts.length === 1) continue
		const replacement = doc.createDocumentFragment()
		parts.forEach((s, i) => {
			if (i % 2 === 0) {
				replacement.append(s)
				return
			}
			const key = s.slice(2, -2) as keyof typeof replacements
			rows +=
				key === 'schedule'
					? page.events.length
					: key === 'availability'
						? page.free.length
						: page.projects.length
			if (rows > 48000) throw new Error('Repeated template too large')
			const list = doc.createElement('ul')
			for (const text of replacements[key]()) {
				const item = doc.createElement('li')
				item.textContent = text
				list.append(item)
			}
			replacement.append(list)
		})
		t.replaceWith(replacement)
	}
	const remote = urls.filter((s) => s.startsWith('https:'))
	return {
		remote: remote.slice(0, imageLimit),
		limited: remote.length > imageLimit,
		build(images: Map<string, string>, dark: boolean) {
			const copy = root.cloneNode(true) as HTMLElement
			let total = 0
			for (const img of copy.querySelectorAll<HTMLImageElement>('img')) {
				const original = urls[Number(img.dataset.slot)]
				delete img.dataset.slot
				const src = original?.startsWith('https:') ? images.get(original) : original
				if (!src || !embeddedImage(src) || total + src.length > 20 * 1024 * 1024) {
					const alt = img.getAttribute('alt') ?? (lang === 'zh-CN' ? '图片不可用' : 'Image unavailable')
					if (alt.trim()) {
						const note = doc.createElement('span')
						note.className = 'showcase-image-note'
						note.textContent = alt
						img.replaceWith(note)
					} else img.remove()
					continue
				}
				img.setAttribute('src', src)
				total += src.length
			}
			return (
				'<!doctype html><html lang="' +
				(lang === 'zh-CN' ? 'zh-CN' : 'en') +
				'"><head><meta charset="UTF-8"><meta name="referrer" content="no-referrer"><meta http-equiv="Content-Security-Policy" content="' +
				csp +
				'"><style>:root{color-scheme:' +
				(dark ? 'dark' : 'light') +
				'}' +
				css +
				'</style></head><body>' +
				copy.innerHTML +
				'</body></html>'
			)
		},
	}
}
