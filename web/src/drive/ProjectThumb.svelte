<script lang="ts">
	import { Archive, File, FileText, Film, Image, Music } from '@lucide/svelte'
	import type { Session } from '../core/session'
	import { taskPreview } from '../core/taskPreview'
	import type { SharedFile } from './projectFiles'

	let { session, row }: { session: Session; row: SharedFile } = $props()
	const icons = { archive: Archive, document: FileText, video: Film, image: Image, audio: Music, other: File }
	let Icon = $derived(icons[row.file_type])
	let image = $state('')

	function thumbnail(node: Element) {
		if (row.file_type !== 'image') return
		const active = new AbortController()
		let url: string | undefined
		const observer = new IntersectionObserver((entries) => {
			if (!entries.some((entry) => entry.isIntersecting) || active.signal.aborted) return
			observer.disconnect()
			void taskPreview(session, row.task_id, { id: row.attachment_id, file: row.file }, active.signal, 'sm')
				.then((blob) => {
					if (!active.signal.aborted && !session.signal.aborted)
						image = url = URL.createObjectURL(blob)
				})
				.catch(() => {}) // Unauthorized or unsupported previews keep the format icon.
		}, { rootMargin: '100px' })
		observer.observe(node)
		return () => {
			active.abort()
			observer.disconnect()
			if (url) URL.revokeObjectURL(url)
		}
	}
</script>

<span aria-hidden="true" data-format={row.file_type} {@attach thumbnail}>
	{#if image}
		<img src={image} alt="" decoding="async" onerror={() => (image = '')} />
	{:else}
		<Icon size={22} strokeWidth={1.6} />
	{/if}
</span>

<style>
	span {
		display: grid;
		place-items: center;
		width: 44px;
		height: 50px;
		color: var(--blue);
		background: color-mix(in srgb, currentColor 8%, var(--paper));
		border-bottom: 2px solid currentColor;
		clip-path: polygon(0 0, 76% 0, 100% 20%, 100% 100%, 0 100%);
	}
	span[data-format='image'] { clip-path: none; }
	span[data-format='archive'] { color: var(--ink); border-color: var(--accent); }
	span[data-format='other'] { color: var(--muted); }
	img { width: 100%; height: 100%; min-height: 0; object-fit: cover; }
</style>
