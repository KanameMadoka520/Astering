<script lang="ts">
	import { ImageOff } from '@lucide/svelte'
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
	let attempt = $state(0)

	$effect(() => {
		attempt
		const request = new AbortController()
		let owned = ''
		url = ''
		failed = false
		fetchCover(task, request.signal)
			.then((blob) => {
				if (request.signal.aborted) return
				owned = URL.createObjectURL(blob)
				url = owned
			})
			.catch(() => {
				if (!request.signal.aborted) failed = true
			})
		return () => {
			request.abort()
			if (owned) URL.revokeObjectURL(owned)
		}
	})
</script>

<div class="cover">
	{#if failed}
		<button class="ba-control" onclick={() => attempt++}>
			<ImageOff size={16} />
			{board.t('coverFailed')} · {board.t('retry')}
		</button>
	{:else if url}
		<img src={url} alt="" decoding="async" onerror={() => (failed = true)} />
	{:else}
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
