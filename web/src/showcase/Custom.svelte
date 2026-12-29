<script lang="ts">
	import { onMount, tick } from 'svelte'
	import { ImageOff, LoaderCircle } from '@lucide/svelte'
	import type { Lang } from '../board/types'
	import type { Publication } from './model'
	import { prepare } from './frame'
	import { fetchImage, imageLimit } from './images'
	let { page, lang, custom }: { page: Publication; lang: Lang; custom: boolean } = $props()
	let zh = $derived(lang === 'zh-CN')
	let dark = $state(false)
	let source = $derived.by(() => {
		try {
			return prepare(page, lang)
		} catch {
			return null
		}
	})
	let images = $state.raw(new Map<string, string>())
	let requested = $state(false),
		loading = $state(false),
		failed = $state(0)
	let frame = $derived(source?.build(images, dark))
	let sites = $derived([
		...new Set((source?.remote ?? []).filter((url) => !images.has(url)).map((url) => new URL(url).hostname)),
	])
	let imageButton = $state<HTMLButtonElement>()
	let article = $state<HTMLIFrameElement>()
	const controller = new AbortController()
	onMount(() => {
		const root = document.documentElement
		const read = () => (dark = ['dark', 'stars'].includes(root.dataset.tone ?? ''))
		read()
		const observer = new MutationObserver(read)
		observer.observe(root, { attributes: true, attributeFilter: ['data-tone'] })
		return () => {
			observer.disconnect()
			controller.abort()
		}
	})
	async function load() {
		if (loading || !source) return
		requested = true
		loading = true
		failed = 0
		const list = source.remote.filter((url) => !images.has(url))
		const result = new Map(images)
		async function next() {
			while (list.length && !controller.signal.aborted) {
				const url = list.shift()!
				try {
					result.set(url, await fetchImage(url, controller.signal))
				} catch {
					if (!controller.signal.aborted) failed++
				}
			}
		}
		await Promise.all([next(), next()])
		if (controller.signal.aborted) return
		const returnToArticle = !failed && document.activeElement === imageButton
		images = result
		loading = false
		if (!returnToArticle) return
		await tick()
		if (!controller.signal.aborted && document.activeElement === document.body)
			article?.focus({ preventScroll: true })
	}
</script>

{#if source && frame}
	{#if sites.length && (!requested || loading || failed)}
		<div class="notice">
			{#if loading}<LoaderCircle size={16} /><span role="status">
					{zh ? '正在读取图片…' : 'Loading images…'}
				</span>
			{:else if failed}
				<span role="status">
					{zh
						? `${failed} 张图片无法加载，仍可阅读图片说明。重试会再次连接：`
						: `${failed} ${failed === 1 ? 'image' : 'images'} unavailable. Descriptions remain visible. Retrying reconnects to `}
					{sites.join(' · ')}
				</span>
			{:else}
				<ImageOff size={16} /><span>
					{zh
						? '默认不加载外部图片。允许后以下网站会收到你的网络请求。'
						: 'External images off. Loading sends requests to these sites.'}
					{sites.join(' · ')}
				</span>
			{/if}
			<button class="action" bind:this={imageButton} aria-disabled={loading} onclick={load}>
				{requested && !loading ? (zh ? '重试图片' : 'Retry images') : zh ? '允许本次加载' : 'Load this time'}
			</button>
		</div>
	{/if}
	{#if source.limited}<p class="notice">
			{zh
				? `只支持前 ${imageLimit} 个外部图片地址。`
				: `Only the first ${imageLimit} remote images are supported.`}
		</p>{/if}
	<iframe
		class={[{ custom }]}
		bind:this={article}
		title={zh ? '自定义公开内容' : 'Public custom content'}
		sandbox=""
		referrerpolicy="no-referrer"
		srcdoc={frame}
	></iframe>
{:else}
	<p class="issue" role="alert">
		{zh
			? '自定义内容无法安全显示，请检查格式与占位符数量。'
			: 'Could not render custom content safely. Check the format and number of placeholders.'}
	</p>
{/if}

<style>
	iframe {
		display: block;
		width: 100%;
		height: clamp(16rem, 42dvh, 38rem);
		border: 1px solid var(--line);
		background: var(--surface);
	}
	iframe.custom {
		height: clamp(22rem, 65dvh, 55rem);
	}
	.notice {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 6px;
		padding: 8px 10px;
		font-size: 0.81rem;
		line-height: 1.55;
		background: var(--paper);
	}
	.notice span {
		flex: 1 1 14rem;
		overflow-wrap: anywhere;
	}
	.action {
		color: var(--blue);
	}
	.action[aria-disabled='true'] {
		opacity: 0.6;
		cursor: progress;
	}
</style>
