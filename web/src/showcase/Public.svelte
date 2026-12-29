<script lang="ts">
	import { localize } from '../i18n/messages.svelte'
	import { tick } from 'svelte'
	import { RefreshCw, Globe2 } from '@lucide/svelte'
	import type { Lang } from '../board/types'
	import type { Publication as Page } from './model'
	import { published, PublicationNetworkError } from './public'
	import Publication from './Publication.svelte'
	import Brand from '../shell/Brand.svelte'
	let { lang, slug }: { lang: Lang; slug: string } = $props()
	let zh = $derived(lang === 'zh-CN')
	let value = $state.raw<Page>(),
		failed = $state(false),
		loading = $state(false),
		offline = $state(false)
	let refresh = $state<() => void>(() => {})
	let main = $state<HTMLElement>()
	let retry = $state<HTMLButtonElement>()
	$effect(() => {
		const path = slug,
			language = lang
		value = undefined
		failed = false
		offline = false
		let request: AbortController | undefined
		let next: number | undefined
		function hide() {
			clearTimeout(next)
			const previous = request
			request = undefined
			previous?.abort()
			value = undefined
			loading = false
		}
		function disconnected() {
			offline = true
			hide()
		}
		function connected() {
			offline = false
			void load()
		}
		async function load() {
			if (document.hidden || request) return
			// Embedded browsers can report offline without losing the same-origin route.
			// Keep the offline event's immediate clearing, but use an actual read on entry and retry.
			clearTimeout(next)
			const controller = new AbortController()
			request = controller
			loading = true
			const limit = window.setTimeout(() => controller.abort(), 30000)
			try {
				const data = await published(path, language, controller.signal)
				if (request === controller) {
					value = data
					failed = false
					offline = false
				}
			} catch (error) {
				if (request === controller) {
					const focused = document.activeElement
					const lostFocus = value && main?.contains(focused)
					value = undefined
					offline = error instanceof PublicationNetworkError && !navigator.onLine
					failed = !offline
					if (lostFocus)
						void tick().then(() => {
							if (document.hidden || slug !== path || lang !== language || value || loading) return
							if (document.activeElement === document.body || document.activeElement === focused)
								retry?.focus({ preventScroll: true })
						})
				}
			} finally {
				clearTimeout(limit)
				if (request === controller) {
					loading = false
					request = undefined
					if (!document.hidden && !offline) next = window.setTimeout(load, 60000)
				}
			}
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
		window.addEventListener('offline', disconnected)
		window.addEventListener('online', connected)
		document.addEventListener('visibilitychange', visibility)
		void load()
		return () => {
			hide()
			window.removeEventListener('pageshow', resume)
			window.removeEventListener('pagehide', hide)
			window.removeEventListener('offline', disconnected)
			window.removeEventListener('online', connected)
			document.removeEventListener('visibilitychange', visibility)
		}
	})
</script>

<svelte:head>
	<title>{value?.title ? value.title + ' · ' : ''}Astering</title>
	<meta name="robots" content="noindex,nofollow,noarchive" />
	<meta name="referrer" content="no-referrer" />
</svelte:head>
<main class="public-showcase" bind:this={main}>
	{#if value}
		<Publication page={value} {lang} />
	{:else}
		<section class="stage">
			<Globe2 size={32} />
			{#if offline}
				<div class="offline" role="status">
					<h1>{zh ? '当前离线' : 'You’re offline'}</h1>
					<p>
						{zh ? '网络恢复后会重新读取公开日程。' : 'The public schedule will reload when you reconnect.'}
					</p>
				</div>
			{:else if failed}
				<h1>{zh ? '页面未公开或暂时无法访问' : 'Not published or temporarily unavailable'}</h1>
				<p>{zh ? '请核对网址，或稍后重试。' : 'Check the address or try again later.'}</p>
			{:else}
				<h1 role="status">{zh ? '正在读取公开日程…' : 'Loading public schedule…'}</h1>
			{/if}
			{#if offline || failed}
				<button class="action solid" onclick={refresh} disabled={loading} bind:this={retry}>
					<RefreshCw size={17} />{localize('sharing.retry', zh ? '重试' : 'Retry')}
				</button>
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
	.offline {
		max-width: 24rem;
		padding-inline: 16px;
		text-align: center;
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
