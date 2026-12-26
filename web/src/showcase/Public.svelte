<script lang="ts">
	import { RefreshCw, Globe2 } from '@lucide/svelte'
	import type { Lang } from '../board/types'
	import type { Publication as Page } from './model'
	import { published } from './public'
	import Publication from './Publication.svelte'
	import Brand from '../shell/Brand.svelte'
	let { lang, slug }: { lang: Lang; slug: string } = $props()
	let zh = $derived(lang === 'zh-CN')
	let value = $state.raw<Page>(),
		failed = $state(false),
		loading = $state(false)
	let refresh = $state<() => void>(() => {})
	$effect(() => {
		const path = slug,
			language = lang
		value = undefined
		failed = false
		let request: AbortController | undefined
		let next: number | undefined
		const stop = () => {
			clearTimeout(next)
			request?.abort()
		}
		async function load() {
			stop()
			if (document.hidden) return
			const controller = new AbortController()
			request = controller
			loading = true
			const limit = window.setTimeout(() => controller.abort(), 30000)
			try {
				const data = await published(path, language, controller.signal)
				if (request === controller) {
					value = data
					failed = false
				}
			} catch {
				if (request === controller) {
					value = undefined
					failed = true
				}
			} finally {
				clearTimeout(limit)
				if (request === controller) {
					loading = false
					request = undefined
					if (!document.hidden) next = window.setTimeout(load, 60000)
				}
			}
		}
		function hide() {
			stop()
			request = undefined
			value = undefined
			loading = false
		}
		function visibility() {
			if (document.hidden) hide()
			else void load()
		}
		const resume = (event: PageTransitionEvent) => {
			if (event.persisted) void load()
		}
		refresh = () => void load()
		window.addEventListener('pageshow', resume)
		window.addEventListener('pagehide', hide)
		document.addEventListener('visibilitychange', visibility)
		void load()
		return () => {
			hide()
			window.removeEventListener('pageshow', resume)
			window.removeEventListener('pagehide', hide)
			document.removeEventListener('visibilitychange', visibility)
		}
	})
</script>

<svelte:head>
	<title>{value?.title ? value.title + ' · ' : ''}Astering</title>
	<meta name="robots" content="noindex,nofollow,noarchive" />
	<meta name="referrer" content="no-referrer" />
</svelte:head>
<main class="public-showcase">
	{#if value}
		<Publication page={value} {lang} />
	{:else}
		<section class="stage">
			<Globe2 size={32} />
			{#if failed}
				<h1>{zh ? '页面未公开或暂时无法访问' : 'Not published or temporarily unavailable'}</h1>
				<p>{zh ? '请核对网址，或稍后重试。' : 'Check the address or try again later.'}</p>
				<button class="action solid" onclick={refresh} disabled={loading}>
					<RefreshCw size={17} />{zh ? '重试' : 'Retry'}
				</button>
			{:else}
				<h1 role="status">{zh ? '正在读取公开日程…' : 'Loading public schedule…'}</h1>
			{/if}
			<Brand />
		</section>
	{/if}
</main>

<style>
	main {
		width: min(100%, 74rem);
		margin-inline: auto;
		padding: clamp(0px, 3vw, 3rem);
		min-height: 0;
		overflow: auto;
		overscroll-behavior: contain;
	}
	.stage {
		margin-top: 15dvh;
		justify-items: center;
		gap: 15px;
	}
	h1 {
		font-size: clamp(1.1rem, 3vw, 1.8rem);
		margin: 0;
	}
	@media (max-width: 540px) {
		main {
			padding: 0;
		}
	}
</style>
