import { Node } from '@tiptap/core'
import { Plugin } from '@tiptap/pm/state'
import { attachPhoto } from './media'
import { compassImageAttributes, readCompassImage, type CompassImageRef } from './images'
import type { Session } from '../core/session'
export const picture = 'compassPhoto'
export type PhotoFailure = { file: number; reason: unknown; retry: (verified?: Blob) => void }
export function imageExtension(
	session: Session,
	space: number,
	labels: [string, string],
	choose: (files: File[], at: number) => void,
	previewFailed: (view: HTMLElement, failure?: PhotoFailure) => void,
) {
	return Node.create({
		name: picture,
		group: 'block',
		atom: true,
		draggable: true,
		selectable: true,
		addAttributes() {
			return {
				fileId: { default: null },
				alt: { default: '' },
				title: { default: '' },
				width: { default: 0 },
				height: { default: 0 },
			}
		},
		parseHTML() {
			return [
				{ tag: 'img[data-compass-image]', getAttrs: (node) => readCompassImage(node as Element) ?? false },
			]
		},
		renderHTML({ node }) {
			return ['img', compassImageAttributes(node.attrs as CompassImageRef)]
		},
		addNodeView() {
			return ({ node }) => {
				const ref = node.attrs as CompassImageRef
				const dom = document.createElement('figure')
				const image = new Image()
				const caption = document.createElement('figcaption')
				const message = document.createElement('span')
				dom.className = 'cs-photo'
				dom.setAttribute('data-drag-handle', '')
				image.alt = ref.alt
				if (ref.width && ref.height) {
					image.width = ref.width
					image.height = ref.height
				}
				caption.textContent = ref.title
				caption.hidden = !ref.title
				message.textContent = labels[0]
				dom.append(image, message, caption)
				let dispose: (() => void) | undefined
				const show = (verified?: Blob) => {
					if (dispose) return
					dispose = attachPhoto(
						session,
						space,
						ref.fileId,
						image,
						(reason) => {
							message.textContent = labels[1]
							image.hidden = true
							previewFailed(dom, { file: ref.fileId, reason, retry })
						},
						() => {
							message.hidden = true
						},
						verified,
					)
				}
				function retry(verified?: Blob) {
					previewFailed(dom)
					dispose?.()
					dispose = undefined
					image.hidden = false
					message.textContent = labels[0]
					show(verified)
				}
				const observer =
					typeof IntersectionObserver !== 'undefined'
						? new IntersectionObserver(
								(entries) => {
									if (entries.some((entry) => entry.isIntersecting)) {
										observer?.disconnect()
										show()
									}
								},
								{ rootMargin: '500px' },
							)
						: undefined
				if (observer) observer.observe(dom)
				else show()
				return {
					dom,
					ignoreMutation: () => true,
					destroy() {
						observer?.disconnect()
						dispose?.()
						previewFailed(dom)
					},
				}
			}
		},
		addProseMirrorPlugins() {
			return [
				new Plugin({
					props: {
						handlePaste(view, event) {
							const files = Array.from(event.clipboardData?.files ?? [])
							if (!view.editable || !files.length) return false
							choose(files, view.state.selection.from)
							return true
						},
						handleDrop(view, event, _, moved) {
							const files = Array.from(event.dataTransfer?.files ?? [])
							if (!view.editable || moved || !files.length) return false
							const pos = view.posAtCoords({ left: event.clientX, top: event.clientY })?.pos
							choose(files, pos ?? view.state.selection.from)
							return true
						},
					},
				}),
			]
		},
	})
}
