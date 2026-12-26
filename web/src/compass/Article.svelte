<script lang="ts">
	import { onDestroy } from 'svelte'
	import type { Session } from '../core/session'
	import type { Lang } from '../board/types'
	import type { CompassPreparedHtml } from './readerHtml'
	import { attachPhoto } from './media'
	import { readCompassImage } from './images'
	import Modal from '../drive/Modal.svelte'
	let {
		session,
		lang,
		space,
		article,
	}: { session: Session; lang: Lang; space: number; article: CompassPreparedHtml } = $props()
	let zoom = $state<{ url: string; alt: string; caption: string }>()
	let zh = $derived(lang === 'zh-CN')
	let work: (() => Promise<boolean>) | undefined
	export async function printable() {
		if (!work) return false
		let timer: ReturnType<typeof setTimeout> | undefined
		try {
			return await Promise.race([
				work(),
				new Promise<boolean>((resolve) => {
					timer = setTimeout(() => resolve(false), 15000)
				}),
			])
		} finally {
			clearTimeout(timer)
		}
	}
	function display(root: HTMLElement) {
		const copy = article
		const area = space
		const account = session
		const missing = zh ? '图片不可用' : 'Image unavailable',
			label = zh ? '放大图片' : 'View image'
		const box = document.createElement('template')
		box.innerHTML = copy.html
		const photos = Array.from(box.content.querySelectorAll('img'))
		const pending = new Map<Element, () => void>()
		const all: Promise<void>[] = []
		const release: (() => void)[] = []
		const near =
			typeof IntersectionObserver !== 'undefined'
				? new IntersectionObserver(
						(entries) => {
							for (const entry of entries) if (entry.isIntersecting) pending.get(entry.target)?.()
						},
						{ rootMargin: '500px' },
					)
				: undefined
		for (const image of photos) {
			const ref = readCompassImage(image)
			if (!ref) {
				image.remove()
				continue
			}
			const control = document.createElement('button')
			control.type = 'button'
			control.className = 'expand'
			control.setAttribute('aria-label', label + ' · ' + (ref.alt || '#' + ref.fileId))
			control.disabled = true
			image.replaceWith(control)
			control.append(image)
			if (ref.width && ref.height) control.style.aspectRatio = ref.width + '/' + ref.height
			pending.set(control, () => {
				pending.delete(control)
				near?.unobserve(control)
				all.push(
					new Promise<void>((resolve) => {
						release.push(
							attachPhoto(
								account,
								area,
								ref.fileId,
								image,
								() => {
									control.classList.add('missing')
									control.textContent = [missing, ref.alt].filter(Boolean).join(' · ')
									control.style.aspectRatio = ''
									resolve()
								},
								() => {
									control.disabled = false
									control.style.aspectRatio = ''
									control.onclick = (ev) => {
										ev.preventDefault()
										zoom = { url: image.src, alt: ref.alt, caption: ref.title }
									}
									resolve()
								},
							),
						)
					}),
				)
			})
		}
		root.replaceChildren(box.content)
		for (const [el, start] of pending)
			if (near) near.observe(el)
			else start()
		let disposed = false
		work = async () => {
			for (const start of pending.values()) start()
			await Promise.all(all)
			return !disposed
		}
		return () => {
			disposed = true
			work = undefined
			near?.disconnect()
			release.forEach((fn) => fn())
			root.replaceChildren()
			zoom = undefined
		}
	}
	onDestroy(() => {
		work = undefined
	})
</script>

<div class="cs-prose" {@attach display}></div>
{#if zoom}
	<Modal {lang} wide title={zh ? '图片' : 'Image'} kicker="COMPASS" close={() => (zoom = undefined)}>
		<img class="large" src={zoom.url} alt={zoom.alt} />
		{#if zoom.caption}<p>{zoom.caption}</p>{/if}
	</Modal>
{/if}

<style>
	.large {
		display: block;
		max-height: 76dvh;
		max-width: 100%;
		margin-inline: auto;
	}
	.cs-prose {
		line-height: 1.86;
		overflow-wrap: anywhere;
		min-width: 0;
	}
	.cs-prose :global(:first-child) {
		margin-top: 0;
	}
	.cs-prose :global(:is(h1, h2, h3, h4, h5, h6)) {
		line-height: 1.38;
		text-wrap: pretty;
		margin-top: 1.7em;
		scroll-margin-top: 2rem;
	}
	.cs-prose :global(a) {
		color: var(--blue);
		text-decoration: underline;
		text-underline-offset: 0.2em;
	}
	.cs-prose :global(blockquote) {
		font-style: italic;
		margin: 1.5em 0;
		border-inline-start: 3px solid var(--cs-accent, var(--blue));
		padding-left: 1em;
	}
	.cs-prose :global(table) {
		display: block;
		width: 100%;
		overflow: auto;
		border-collapse: collapse;
	}
	.cs-prose :global(td),
	.cs-prose :global(th) {
		border: 1px solid var(--line);
		padding: 0.3em 0.65em;
	}
	.cs-prose :global(pre) {
		white-space: pre-wrap;
		background: var(--paper);
		padding: 1em;
		line-height: 1.4;
	}
	.cs-prose :global(.compass-figure) {
		display: block;
		margin: 1.5em 0;
		text-align: center;
	}
	.cs-prose :global(.compass-figure__caption) {
		display: block;
		color: var(--muted);
		font: 500 0.84rem/1.6 var(--font);
		margin: 0.6em 0 0;
	}
	.cs-prose :global(.expand) {
		display: inline-block;
		max-width: 100%;
		padding: 0;
		cursor: zoom-in;
	}
	.cs-prose :global(.expand:disabled) {
		min-width: 50%;
		min-height: 44px;
		background: var(--paper);
		cursor: default;
	}
	.cs-prose :global(.expand.missing) {
		opacity: 1;
		color: var(--muted);
		padding: 1em;
		font-size: 0.88rem;
	}
	.cs-prose :global(img) {
		display: block;
		max-width: 100%;
		max-height: 80dvh;
		object-fit: contain;
		height: auto;
	}
</style>
