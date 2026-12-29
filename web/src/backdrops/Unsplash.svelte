<script lang="ts">
	import { localize } from '../i18n/messages.svelte'
	import { untrack } from 'svelte'
	import { createQuery } from '@tanstack/svelte-query'
	import { backgroundsUnsplashSearch } from '@sdk/sdk.gen'
	import type { Image } from '@sdk/types.gen'
	import type { Session } from '../core/session'
	import type { Lang } from '../board/types'
	import { imageId, author } from './model'
	import { photo } from './service'
	import { Search } from '@lucide/svelte'
	let {
		session,
		lang,
		select,
		disabled,
	}: { session: Session; lang: Lang; select: (image: Image) => void; disabled: boolean } = $props()
	let zh = $derived(lang === 'zh-CN')
	let input = $state(''),
		q = $state<string>(),
		page = $state(1)
	const result = createQuery(() => {
		const term = q,
			index = page
		return {
			queryKey: ['background-search', term, index],
			gcTime: 0,
			enabled: term !== undefined,
			retry: false,
			queryFn: async ({ signal }) => {
				const { data, response } = await backgroundsUnsplashSearch({
					client: session.client,
					query: { q: term, page: index },
					signal,
				})
				session.check()
				const items = (data.items ?? []).filter((image) => imageId(image.id))
				const more = response.headers.get('x-astering-has-next')
				return {
					items,
					more:
						more === null ? (data.total_pages ?? 0) > index || (data.items?.length ?? 0) >= 25 : more === '1',
				}
			},
		}
	})
	function search() {
		if (disabled) return
		const current = input.trim()
		if (current === q && page === 1) void result.refetch()
		else {
			q = current
			page = 1
		}
	}
	function thumbnail(image: Image) {
		return (node: HTMLImageElement) => {
			const id = untrack(() => image.id!)
			const life = new AbortController()
			let url: string | undefined
			const observer = new IntersectionObserver(([record]) => {
				if (!record.isIntersecting) return
				observer.disconnect()
				void photo(session, id, life.signal)
					.then((file) => {
						if (!life.signal.aborted) {
							url = URL.createObjectURL(file)
							node.src = url
						}
					})
					.catch(() => {
						if (!life.signal.aborted) node.alt = zh ? '图片预览失败' : 'Preview failed'
					})
			})
			observer.observe(node)
			return () => {
				life.abort()
				observer.disconnect()
				if (url) URL.revokeObjectURL(url)
			}
		}
	}
</script>

<div class="photos">
	<strong>Unsplash</strong>
	<p class="hint">
		{zh ? '搜索词会通过本站发送给 Unsplash。' : 'Your search terms will be sent to Unsplash via this site.'}
	</p>
	<form
		onsubmit={(e) => {
			e.preventDefault()
			search()
		}}
	>
		<input
			aria-label={zh ? '搜索 Unsplash' : 'Search Unsplash'}
			placeholder={zh ? '例如 雪山' : 'Snow mountains'}
			type="search"
			bind:value={input}
		/>
		<button class="action solid" disabled={disabled || result.isFetching}>
			<Search size={16} />{zh ? '搜索' : 'Search'}
		</button>
	</form>
	{#if q !== undefined}
		{#if result.isError}<p class="critical" role="alert">
				{zh ? '搜索未完成，请稍后重试。' : 'Search failed. Try again.'}
			</p>
		{:else if result.data}
			<div class="grid">
				{#each result.data.items as image (image.id)}
					{const credit = $derived(author(image.info))}
					<div class="image">
						<button
							{disabled}
							aria-label={(zh ? '预览 ' : 'Preview ') + (credit?.name ?? image.id)}
							onclick={() => select(image)}
						>
							<img alt="" {@attach thumbnail(image)} />
						</button>
						{#if credit}<a href={credit.url} target="_blank" rel="noopener noreferrer">{credit.name}</a>{/if}
					</div>
				{:else}
					<p>{zh ? '没有找到图片。' : 'No images found.'}</p>
				{/each}
			</div>
			<div class="pages">
				<button class="action frame" disabled={disabled || page <= 1} onclick={() => page--}>
					{localize('misc.previous', zh ? '上一页' : 'Previous')}
				</button>
				{page}
				<button class="action frame" disabled={disabled || !result.data.more} onclick={() => page++}>
					{localize('misc.next', zh ? '下一页' : 'Next')}
				</button>
			</div>
		{:else}<progress aria-label={zh ? '搜索中' : 'Searching'}></progress>{/if}
	{/if}
	<a
		class="hint"
		href="https://unsplash.com/?utm_source=astering&utm_medium=referral"
		target="_blank"
		rel="noopener noreferrer"
	>
		{zh ? '图片来自' : 'Images by'} Unsplash ↗
	</a>
</div>

<style>
	form,
	.pages {
		display: flex;
		align-items: center;
		gap: 6px;
		margin-block: 8px;
	}
	form button {
		flex-shrink: 0;
	}
	form input {
		min-width: 0;
	}
	.grid {
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(min(130px, 100%), 1fr));
		gap: 10px;
	}
	.image {
		display: grid;
		gap: 4px;
		overflow-wrap: anywhere;
		align-content: start;
	}
	.image button {
		display: block;
		padding: 0;
		width: 100%;
		aspect-ratio: 1.75;
		overflow: hidden;
		background: var(--paper);
	}
	.image img {
		display: block;
		width: 100%;
		height: 100%;
		object-fit: cover;
	}
	a {
		color: var(--blue);
	}
</style>
