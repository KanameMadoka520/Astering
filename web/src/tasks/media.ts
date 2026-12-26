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

export function prepareBody(html: string, task: Card) {
	// Work in inert template content. No original src, srcset or arbitrary
	// attribute is ever inserted into the live document or the editor.
	const template = document.createElement('template')
	template.innerHTML = html
	const source = template.content
	let protectedBody = !!source.querySelector(
		'video,audio,iframe,figure,input,label,svg,details,summary,object,picture,mention-user,[data-checked],[data-type],[data-id],[style]',
	)
	const files = new Map(task.attachments?.map((f) => [f.id, f]))
	for (const node of source.querySelectorAll('[data-attachment]')) node.removeAttribute('data-attachment')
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
			if (img.alt) span.setAttribute('data-alt', img.alt)
			if (img.title) span.title = img.title
			if ([...img.attributes].some((a) => !['src', 'data-src', 'alt', 'title'].includes(a.name)))
				protectedBody = true
		}
		img.replaceWith(span)
	}
	return { html: taskMarkup(template.innerHTML), protectedBody }
}

type Media = { file: TaskAttachment; alt?: string; title?: string }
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
						signal,
					})
					if (!(data instanceof Blob) || data.type !== 'image/jpeg') throw new Error('No preview')
					return data
				},
			})
			if (!alive || session.signal.aborted) return
			const img = document.createElement('img')
			img.alt = label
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

export function mountBody(element: HTMLElement, html: string, session: Session, task: Card, lang: Lang) {
	if (!/<img\b/i.test(html)) {
		element.replaceChildren(fragment(html))
		return
	}
	const root = fragment(prepareBody(html, task).html, true)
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
