<script lang="ts">
	import { ImageOff } from '@lucide/svelte'
	import { untrack } from 'svelte'
	import type { BoardProps, Task } from './types'
	import type { BoardModel } from './model.svelte'

	let {
		board,
		task,
		fetchCover,
	}: {
		board: BoardModel
		task: Task
		fetchCover: NonNullable<BoardProps['getcover']>
	} = $props()

	let url = $state('')
	let failed = $state(false)
	let pending = $state(false)
	let cover = $state<HTMLDivElement>()
	let attempt = $state(0)
	let taskId = $derived(task.id)
	let attachmentId = $derived(task.cover_image_attachment_id)

	$effect(() => {
		attempt
		const element = cover
		const fetch = fetchCover
		url = ''
		failed = false
		pending = false
		if (!element || !taskId || !attachmentId) return
		const current = untrack(() => task)
		const request = new AbortController()
		let owned = ''
		let started = false
		let observer: IntersectionObserver | undefined
		function load() {
			if (started || request.signal.aborted) return
			started = true
			observer?.disconnect()
			pending = true
			fetch(current, request.signal)
				.then((blob) => {
					if (request.signal.aborted) return
					owned = URL.createObjectURL(blob)
					url = owned
				})
				.catch(() => {
					if (!request.signal.aborted) failed = true
				})
				.finally(() => {
					if (!request.signal.aborted) pending = false
				})
		}
		// Virtual rows include overscan. The cover itself must intersect the
		// visible scrollport before requesting private media.
		if (typeof IntersectionObserver === 'function') {
			const threshold = 0.001
			observer = new IntersectionObserver((entries) => {
				const last = entries.at(-1)
				if (last && last.intersectionRatio >= threshold) load()
			}, { threshold })
			observer.observe(element)
		} else load()
		return () => {
			observer?.disconnect()
			request.abort()
			if (owned) URL.revokeObjectURL(owned)
		}
	})
</script>

<div class="cover" bind:this={cover}>
	{#if failed}
		<button class="ba-control" onclick={() => attempt++}>
			<ImageOff size={16} />
			{board.t('coverFailed')} · {board.t('retry')}
		</button>
	{:else if url}
		<img src={url} alt="" decoding="async" onerror={() => (failed = true)} />
	{:else if pending}
		<span role="status">{board.t('loading')}</span>
	{/if}
</div>

<style>
	.cover {
		aspect-ratio: 2.45;
		background-color: var(--paper);
		font-size: 0.8125rem;
		display: grid;
		place-items: center;
		margin-block: -0.25rem 0.675rem;
		color: var(--muted);
	}
	img {
		width: 100%;
		aspect-ratio: 2.45;
		object-fit: cover;
	}
</style>
