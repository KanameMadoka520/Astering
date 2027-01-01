<script lang="ts">
	import { ArrowUpRight, ChevronLeft, ChevronRight } from '@lucide/svelte'
	import type { WellnessEntry } from '@sdk/types.gen'
	import { localize } from '../i18n/messages.svelte'
	import Modal from '../drive/Modal.svelte'
	import type { Journal } from './types'
	import Photo from './Photo.svelte'

	let {
		journal,
		entry,
		photoIds,
	}: {
		journal: Journal
		entry: WellnessEntry
		photoIds: readonly (string | null)[]
	} = $props()
	const session = $derived(journal.session)
	const zh = $derived(journal.lang === 'zh-CN')
	const many = $derived(photoIds.length > 1)
	const driveIds = $derived(
		entry.owner_id === session.user.id && entry.photo_file_ids?.length === photoIds.length
			? entry.photo_file_ids
			: undefined,
	)
	const driveLabel = $derived(localize('wellness.viewPhotoInDrive', zh ? '在网盘查看照片' : 'View photo in Drive'))
	function driveHref(index: number) {
		const id = driveIds?.[index]
		if (id && Number.isSafeInteger(id) && id > 0) return '/drive?origin=wellness&file=' + id
	}
	function openDrive(event: MouseEvent, href: string) {
		if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
		event.preventDefault()
		journal.nav.go(href)
	}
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
			{const href = $derived(driveHref(i))}
			<div class="wj-gallery-item">
				<Photo
					bind:this={items[photoId ?? '']}
					{session}
					{entry}
					{zh}
					{photoId}
					index={many ? i + 1 : undefined}
					open={many ? () => (selected = photoId) : undefined}
				/>
				{#if href}
					<a
						class="wj-link"
						{href}
						aria-label={many
							? localize('wellness.viewNumberedPhotoInDrive', zh ? '在网盘查看照片 {number}' : 'View photo {number} in Drive')
									.replace('{number}', String(i + 1))
							: driveLabel}
						onclick={(e) => openDrive(e, href)}
					>
						{localize('wellness.viewInDrive', zh ? '在网盘查看' : 'View in Drive')}<ArrowUpRight size={14} />
					</a>
				{/if}
			</div>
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

<style>
	.wj-gallery-item {
		flex: none;
	}
	.wj-gallery-item a {
		display: flex;
		align-items: center;
		gap: 4px;
		min-height: 34px;
		width: fit-content;
	}
	@media (pointer: coarse) {
		.wj-gallery-item a { min-height: 44px; }
	}
</style>
