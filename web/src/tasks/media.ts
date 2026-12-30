import { cameraHint } from '../core/cameraPhoto'
import { normalizeLists, drawBoxes, stages } from './checklist'
import { taskPreview } from '../core/taskPreview'
import type { TaskAttachment } from '@sdk/types.gen'
import { fragment, taskMarkup } from '../editor/clean'
import { Failure, type Session } from '../core/session'
import type { Card } from '../board/hierarchy'
import type { Lang } from '../board/types'

export const isPhoto = (f: TaskAttachment) =>
	/^image\/(png|jpe?g|gif|webp|bmp|tiff)$/i.test(f.file?.mime ?? '') || cameraHint(f.file?.mime, f.file?.name)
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
export type PreparedBody = Readonly<{
	render: () => DocumentFragment
	protectedBody: boolean
	images: ReadonlyMap<number, TaskAttachment | undefined>
	summary?: ReturnType<typeof stages>
}>

// Keep only the metadata of referenced images for the lifetime of one
// reader. A board card and its detail GET have different object identities.
// Refreshes and unrelated uploads shouldn't discard a decoded picture.
function sameMedia(previous: PreparedBody, task: BodySource) {
	if (!previous.images.size) return true
	const files = new Map(task.attachments?.map((f) => [f.id, f]))
	for (const [id, before] of previous.images) {
		const after = files.get(id)
		if (
			before?.id !== after?.id ||
			before?.file?.id !== after?.file?.id ||
			before?.file?.created !== after?.file?.created ||
			before?.file?.size !== after?.file?.size ||
			before?.file?.name !== after?.file?.name ||
			before?.file?.mime !== after?.file?.mime
		)
			return false
	}
	return true
}

export function bodyReader(options?: { summarize: boolean }) {
	let previous: { input: string; id: number; body: PreparedBody } | undefined
	return (input: string, task: BodySource) => {
		if (previous && previous.input === input && previous.id === task.id && sameMedia(previous.body, task))
			return previous.body
		const { markup, ...metadata } = prepareTemplate(input, task, options?.summarize)
		// Only release DOMPurify's clean fragment to a reader. Don't create
		// and then reparse a second copy of the same sanitized HTML string.
		const body = { ...metadata, render: () => fragment(markup, true) }
		previous = { input, id: task.id, body }
		return body
	}
}

// The editor consumes an HTML string, while readers consume a fragment.
// Both paths sanitize at the boundary, with the same attachment allowlist.
export function prepareBody(html: string, task: BodySource) {
	const { markup, protectedBody } = prepareTemplate(html, task)
	return { html: taskMarkup(markup), protectedBody }
}

function prepareTemplate(html: string, task: BodySource, summarize = false) {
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
	const summary = summarize && html.includes('taskItem') ? stages(source) : undefined
	const images = new Map<number, TaskAttachment | undefined>()
	const pictures = source.querySelectorAll('img')
	const files = pictures.length ? new Map(task.attachments?.map((f) => [f.id, f])) : undefined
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
	for (const img of pictures) {
		const path = img.getAttribute('data-src') || img.getAttribute('src') || ''
		const id = localImage(path, task.id, location.origin)
		const file = id ? files?.get(id) : undefined
		if (id) {
			// A missing reference must also be rechecked if it becomes available.
			const metadata = file?.file
			images.set(
				id,
				file && {
					id,
					file: metadata && {
						id: metadata.id,
						created: metadata.created,
						size: metadata.size,
						name: metadata.name,
						mime: metadata.mime,
					},
				},
			)
		}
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
	return { markup: template.innerHTML, protectedBody, images, summary }
}

type Media = { file: TaskAttachment; alt?: string | null; title?: string }
export function attachPhoto(
	node: HTMLElement,
	session: Session,
	task: number,
	source: Media,
	lang: Lang,
	failed?: () => void,
) {
	const id = source.file.id!
	const label = source.alt || source.file.file?.name || '#' + id
	const zh = lang === 'zh-CN'
	node.className = 'task-image'
	node.contentEditable = 'false'
	node.textContent = (zh ? '正在读取图片 · ' : 'Loading image · ') + label
	let url = '',
		alive = true,
		loading = false
	let retry: number | undefined
	const lifetime = new AbortController()
	function unavailable() {
		lifetime.abort()
		node.textContent = (zh ? '图片不可用 · ' : 'Preview unavailable · ') + label
		failed?.()
	}
	async function load(secondAttempt = false) {
		if (!alive || loading || session.signal.aborted) return
		loading = true
		try {
			const data = await taskPreview(session, task, source.file, lifetime.signal)
			if (!alive || session.signal.aborted) return
			const img = document.createElement('img')
			// A deliberately empty alternative marks a decorative image.
			img.alt = source.alt ?? source.file.file?.name ?? '#' + id
			img.decoding = 'async'
			if (source.title) img.title = source.title
			url = URL.createObjectURL(data)
			img.src = url
			img.onerror = () => {
				if (alive) unavailable()
			}
			node.replaceChildren(img)
		} catch (error) {
			if (!alive || session.signal.aborted) return
			// A later detail GET may keep this very same element. A temporary
			// preview failure must be able to recover without reopening the task.
			const transient =
				error instanceof Failure
					? [408, 500, 502, 503, 504].includes(error.status)
					: error instanceof TypeError
			const delay = error instanceof Failure && error.retryAt ? error.retryAt - Date.now() : 0
			if (!secondAttempt && transient && delay <= 5000) {
				node.textContent = (zh ? '正在重试图片 · ' : 'Retrying image · ') + label
				retry = window.setTimeout(
					() => {
						loading = false
						void load(true)
					},
					Math.max(500, delay),
				)
				return
			}
			unavailable()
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
		lifetime.abort()
		window.clearTimeout(retry)
		watch?.disconnect()
		if (url) URL.revokeObjectURL(url)
	}
}

export const usesTaskMarkup = (html: string) =>
	/<img\b|data-checked|data-type|mention-user|data-comment-id/i.test(html)

type PhotoSlot = {
	node: HTMLElement
	release: () => void
	failed: boolean
}

export function mountBody(element: HTMLElement, session: Session, taskId: number, lang: Lang) {
	let photos = new Map<string, PhotoSlot[]>()
	const zh = lang === 'zh-CN'
	let disposed = false
	function release() {
		if (disposed) return
		disposed = true
		session.signal.removeEventListener('abort', release)
		for (const slots of photos.values()) for (const slot of slots) slot.release()
		photos.clear()
		element.replaceChildren()
	}
	session.signal.addEventListener('abort', release, { once: true })
	function render(
		html: string,
		body: PreparedBody | undefined,
		change?: (index: number, value: boolean) => void,
		original?: (id: number) => void,
	) {
		if (disposed || session.signal.aborted) return []
		const root = body ? body.render() : fragment(html)
		const boxes = body ? drawBoxes(root, zh, body.protectedBody ? undefined : change) : []
		if (body && original)
			for (const block of root.querySelectorAll<HTMLElement>('blockquote[data-comment-id]')) {
				const value = block.dataset.commentId ?? ''
				const id = Number(value)
				if (!/^[1-9]\d*$/.test(value) || !Number.isSafeInteger(id)) continue
				const btn = document.createElement('button')
				btn.type = 'button'
				btn.className = 'ba-control'
				btn.textContent = (zh ? '查看原评论' : 'Original comment') + ' #' + id
				btn.onclick = () => original(id)
				block.prepend(btn)
			}
		const next = new Map<string, PhotoSlot[]>()
		if (body)
			for (const node of root.querySelectorAll<HTMLElement>('span[data-attachment]')) {
				const file = body.images.get(Number(node.dataset.attachment))
				if (!file) {
					node.textContent =
						(zh ? '图片缺失或来自外部，未加载' : 'Missing or external image') +
						(node.textContent ? ' · ' + node.textContent : '')
					continue
				}
				const alt = node.dataset.alt
				const title = node.title
				const info = file.file
				const key = JSON.stringify([
					file.id,
					info?.id,
					info?.created,
					info?.size,
					info?.mime,
					info?.name,
					alt,
					title,
				])
				const slots = next.get(key) ?? []
				// Match each occurrence in the freshly sanitized body, even when an image is repeated.
				const previous = photos.get(key)?.[slots.length]
				if (previous && !previous.failed) {
					node.replaceWith(previous.node)
					slots.push(previous)
				} else {
					previous?.release()
					const slot: PhotoSlot = {
						node,
						failed: false,
						release: attachPhoto(node, session, taskId, { file, alt, title }, lang, () => {
							slot.failed = true
						}),
					}
					slots.push(slot)
				}
				next.set(key, slots)
			}
		for (const [key, slots] of photos) {
			for (let index = next.get(key)?.length ?? 0; index < slots.length; index++) slots[index]!.release()
		}
		photos = next
		element.replaceChildren(root)
		return boxes
	}
	return { render, release }
}
