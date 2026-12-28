import { normalizeLists, drawBoxes } from './checklist'
import { taskAttachmentsPreview } from '@sdk/sdk.gen'
import type { TaskAttachment } from '@sdk/types.gen'
import { fragment, taskMarkup } from '../editor/clean'
import type { Session } from '../core/session'
import type { Card } from '../board/hierarchy'
import type { Lang } from '../board/types'

export const isPhoto = (f: TaskAttachment) =>
	/^image\/(png|jpe?g|gif|webp|bmp|tiff)$/i.test(f.file?.mime ?? '')
export const attachmentPath = (task: number, id: number) => '/api/v2/tasks/' + task + '/attachments/' + id

export function localImage(source: string, task: number, origin: string) {
	if (!source || /[\\\u0000-\u001f]/.test(source) || !/^(?:https?:\/\/|\/)/i.test(source)) return
	try {
		const u = new URL(source, origin)
		if (u.username || u.password || u.origin !== origin) return
		const parts = /^\/(?:api\/v[12]\/)?tasks\/([1-9]\d*)\/attachments\/([1-9]\d*)(?:\/preview)?\/?$/.exec(
			u.pathname,
		)
		if (parts && Number(parts[1]) === task && Number.isSafeInteger(Number(parts[2]))) return Number(parts[2])
	} catch {
		/* Invalid URLs have no attachment identity. */
	}
}

type BodySource = Pick<Card, 'id' | 'attachments'>

export function prepareBody(html: string, task: BodySource) {
	// Work in inert template content. No original src, srcset or arbitrary
	// attribute is ever inserted into the live document or the editor.
	const template = document.createElement('template')
	template.innerHTML = html
	const source = template.content
	let protectedBody =
		normalizeLists(source) ||
		!!source.querySelector(
			'video,audio,iframe,figure,input,label,svg,details,summary,object,picture,[data-id]:not(mention-user),[style]',
		)
	const files = new Map(task.attachments?.map((f) => [f.id, f]))
	for (const node of source.querySelectorAll('[data-attachment]')) node.removeAttribute('data-attachment')
	for (const node of source.querySelectorAll('[data-member]')) node.removeAttribute('data-member')
	for (const ref of source.querySelectorAll<HTMLElement>('mention-user')) {
		const id = ref.dataset.id
		const span = source.ownerDocument.createElement('span')
		if (!id || /[\s\x00-\x1f]/.test(id) || id.length > 255) {
			span.textContent = ref.textContent || ref.dataset.label || '@?'
			protectedBody = true
		} else {
			span.dataset.member = id
			if (ref.dataset.label) span.dataset.label = ref.dataset.label
			span.textContent = '@' + id
			span.title = ref.dataset.label ?? id
		}
		ref.replaceWith(span)
	}
	for (const img of source.querySelectorAll('img')) {
		const path = img.getAttribute('data-src') || img.getAttribute('src') || ''
		const id = localImage(path, task.id, location.origin)
		const file = id ? files.get(id) : undefined
		const span = document.createElement('span')
		if (!id || !file) {
			protectedBody = true
			span.textContent = img.alt || '▧'
			span.setAttribute('data-attachment', 'missing')
		} else {
			span.setAttribute('data-attachment', String(id))
			if (img.hasAttribute('alt')) span.setAttribute('data-alt', img.alt)
			if (img.title) span.title = img.title
			if ([...img.attributes].some((a) => !['src', 'data-src', 'alt', 'title'].includes(a.name)))
				protectedBody = true
		}
		img.replaceWith(span)
	}
	return { html: taskMarkup(template.innerHTML), protectedBody }
}

type Media = { file: TaskAttachment; alt?: string | null; title?: string }
export function attachPhoto(node: HTMLElement, session: Session, task: number, source: Media, lang: Lang) {
	const id = source.file.id!
	const label = source.alt || source.file.file?.name || '#' + id
	const zh = lang === 'zh-CN'
	node.className = 'task-image'
	node.contentEditable = 'false'
	node.textContent = (zh ? '正在读取图片 · ' : 'Loading image · ') + label
	let url = '',
		alive = true,
		loading = false
	async function load() {
		if (!alive || loading || session.signal.aborted) return
		loading = true
		try {
			const data = await session.cache.fetchQuery({
				queryKey: ['task-image', task, id, source.file.file?.id],
				staleTime: 0,
				gcTime: 15000,
				retry: false,
				queryFn: async ({ signal }) => {
					const { data } = await taskAttachmentsPreview({
						client: session.client,
						path: { task, attachment: id },
						query: { size: 'xl' },
						parseAs: 'blob',
						cache: 'no-cache',
						signal,
					})
					if (!(data instanceof Blob) || data.type !== 'image/jpeg') throw new Error('No preview')
					return data
				},
			})
			if (!alive || session.signal.aborted) return
			const img = document.createElement('img')
			// A deliberately empty alternative marks a decorative image.
			img.alt = source.alt ?? source.file.file?.name ?? '#' + id
			img.decoding = 'async'
			if (source.title) img.title = source.title
			url = URL.createObjectURL(data)
			img.src = url
			img.onerror = () => {
				if (alive) node.textContent = (zh ? '图片不可用 · ' : 'Preview unavailable · ') + label
			}
			node.replaceChildren(img)
		} catch {
			if (alive) node.textContent = (zh ? '图片不可用 · ' : 'Preview unavailable · ') + label
		}
	}
	let watch: IntersectionObserver | undefined
	if (typeof IntersectionObserver === 'undefined') void load()
	else {
		watch = new IntersectionObserver(
			(entries) => {
				if (entries.some((entry) => entry.isIntersecting)) {
					watch?.disconnect()
					void load()
				}
			},
			{ rootMargin: '160px' },
		)
		watch.observe(node)
	}
	return () => {
		alive = false
		watch?.disconnect()
		if (url) URL.revokeObjectURL(url)
	}
}

export function mountBody(
	element: HTMLElement,
	html: string,
	session: Session,
	task: BodySource,
	lang: Lang,
	change?: (index: number, value: boolean) => void,
	original?: (id: number) => void,
) {
	if (!/<img\b|data-checked|data-type|mention-user|data-comment-id/i.test(html)) {
		element.replaceChildren(fragment(html))
		return
	}
	const body = prepareBody(html, task)
	const root = fragment(body.html, true)
	drawBoxes(root, lang === 'zh-CN', body.protectedBody ? undefined : change)
	if (original)
		for (const block of root.querySelectorAll<HTMLElement>('blockquote[data-comment-id]')) {
			const value = block.dataset.commentId ?? ''
			const id = Number(value)
			if (!/^[1-9]\d*$/.test(value) || !Number.isSafeInteger(id)) continue
			const btn = document.createElement('button')
			btn.type = 'button'
			btn.className = 'ba-control'
			btn.textContent = (lang === 'zh-CN' ? '查看原评论' : 'Original comment') + ' #' + id
			btn.onclick = () => original(id)
			block.prepend(btn)
		}
	const files = new Map(task.attachments?.map((f) => [f.id, f]))
	const cleanups: Array<() => void> = []
	for (const node of root.querySelectorAll<HTMLElement>('span[data-attachment]')) {
		const file = files.get(Number(node.dataset.attachment))
		if (file)
			cleanups.push(
				attachPhoto(node, session, task.id, { file, alt: node.dataset.alt, title: node.title }, lang),
			)
		else
			node.textContent =
				(lang === 'zh-CN' ? '图片缺失或来自外部，未加载' : 'Missing or external image') +
				(node.textContent ? ' · ' + node.textContent : '')
	}
	element.replaceChildren(root)
	return () => {
		for (const cleanup of cleanups) cleanup()
	}
}
