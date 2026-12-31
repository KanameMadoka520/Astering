<script lang="ts">
	import { ChevronLeft, ChevronRight } from '@lucide/svelte'
	import type { WellnessEntry } from '@sdk/types.gen'
	import type { Session } from '../core/session'
	import Modal from '../drive/Modal.svelte'
	import Photo from './Photo.svelte'

	let {
		session,
		entry,
		zh,
		photoIds,
	}: {
		session: Session
		entry: WellnessEntry
		zh: boolean
		photoIds: readonly (string | null)[]
	} = $props()
	const many = $derived(photoIds.length > 1)
	let items = $state<Record<string, ReturnType<typeof Photo> | undefined>>({})
	let selected = $state<string | null | undefined>()
	const position = $derived(selected === undefined ? -1 : photoIds.indexOf(selected))
	const current = $derived(position >= 0 ? items[selected ?? ''] : undefined)
	const photo = $derived(current?.preview())
	const title = $derived((zh ? '餐食照片' : 'Meal photo') + (many ? ' ' + (position + 1) : ''))
	let touch: Touch | undefined
	function step(by: number) {
		const next = photoIds[position + by]
		if (position < 0 || next === undefined) return
		selected = next
		items[next ?? '']?.reveal()
	}
	function swipe(e: TouchEvent) {
		const start = touch
		touch = undefined
		if (!start || e.touches.length || e.changedTouches.length !== 1) return
		const end = e.changedTouches[0]
		const dx = end.clientX - start.clientX
		if (Math.abs(dx) > Math.max(50, Math.abs(end.clientY - start.clientY) * 1.5)) step(dx > 0 ? -1 : 1)
	}
	$effect(() => {
		if (!current || !many) return
		function key(e: KeyboardEvent) {
			if (e.altKey || e.ctrlKey || e.metaKey || e.defaultPrevented) return
			if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return
			e.preventDefault()
			step(e.key === 'ArrowLeft' ? -1 : 1)
		}
		window.addEventListener('keydown', key)
		return () => window.removeEventListener('keydown', key)
	})
</script>

<div class={['wj-gallery', { many }]}>
	{#if many}
		<small>{zh ? `${photoIds.length} 张照片` : `${photoIds.length} photos`}</small>
	{/if}
	<!-- svelte-ignore a11y_no_noninteractive_tabindex (The strip scrolls from the keyboard.) -->
	<div
		class="wj-photo-strip"
		role="region"
		aria-label={zh ? '餐食照片' : 'Meal photos'}
		tabindex={many ? 0 : undefined}
	>
		{#each photoIds as photoId, i (photoId)}
			<Photo
				bind:this={items[photoId ?? '']}
				{session}
				{entry}
				{zh}
				{photoId}
				index={many ? i + 1 : undefined}
				open={many ? () => (selected = photoId) : undefined}
			/>
		{/each}
	</div>
</div>

{#if current && photo}
	<Modal
		{title}
		kicker={entry.local_day}
		lang={zh ? 'zh-CN' : 'en'}
		close={() => (selected = undefined)}
		wide
	>
		{#if photo.url}
			<img
				class="wj-full-photo"
				src={photo.url}
				alt={title}
				ontouchstart={(e) => (touch = e.touches.length === 1 ? e.touches[0] : undefined)}
				ontouchend={swipe}
			/>
		{:else if photo.failed}
			<button class="wj-link" onclick={() => current?.retry()}>{zh ? '重试加载' : 'Retry'}</button>
		{:else}
			<span role="status">{zh ? '加载照片…' : 'Loading photo…'}</span>
		{/if}
		{#snippet footer()}
			{#if many}
				<button type="button" class="wj-btn" disabled={position <= 0} onclick={() => step(-1)}>
					<ChevronLeft size={16} />{zh ? '上一张' : 'Previous'}
				</button>
				<span class="digits" aria-live="polite">{position + 1} / {photoIds.length}</span>
				<button
					type="button"
					class="wj-btn"
					disabled={position >= photoIds.length - 1}
					onclick={() => step(1)}
				>
					{zh ? '下一张' : 'Next'}<ChevronRight size={16} />
				</button>
			{/if}
		{/snippet}
	</Modal>
{/if}
