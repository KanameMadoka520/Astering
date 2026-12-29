<script lang="ts">
	import { RefreshCw } from '@lucide/svelte'
	import { onDestroy } from 'svelte'
	import type { Navigation } from '../core/navigation.svelte'
	let { zh, nav }: { zh: boolean; nav: Navigation } = $props()
	let online = $state(navigator.onLine)
	let unsaved = $state(false)
	let checking = $state(false)
	let unreachable = $state(false)
	let currentPage = $derived(
		nav.url.origin === location.origin ? nav.url.origin + nav.url.pathname + nav.url.search : undefined,
	)
	let probe: AbortController | undefined
	onDestroy(() => probe?.abort())
	// Browser module maps can remember a failed import until the document is replaced.
	// Never trigger a reload from a failed asset or on network changes alone.
	async function reload() {
		if (checking) return
		unsaved = !nav.canReload()
		if (unsaved) return
		// Intranet browsers can report offline while the service is reachable.
		// Only probe the public shell after an explicit click, without credentials.
		if (!online || !navigator.onLine) {
			const here = location.href
			const controller = (probe = new AbortController())
			const timeout = setTimeout(() => controller.abort(), 5000)
			checking = true
			unreachable = false
			try {
				const response = await fetch('/', {
					method: 'HEAD',
					signal: controller.signal,
					credentials: 'omit',
					redirect: 'error',
					cache: 'no-store',
					referrerPolicy: 'no-referrer',
				})
				unreachable =
					response.status !== 200 || !/^text\/html(?:;|$)/i.test(response.headers.get('content-type') ?? '')
			} catch {
				unreachable = true
			} finally {
				clearTimeout(timeout)
				checking = false
				probe = undefined
			}
			if (controller.signal.aborted || unreachable || here !== location.href) return
			unsaved = !nav.canReload()
		}
		if (!unsaved) location.reload()
	}
</script>

<svelte:window bind:online />

<div class="stage" role="status" data-module-issue>
	<strong>{zh ? '暂时无法打开此页面' : 'Could not open this page'}</strong>
	{#if unsaved}<p>
			{zh
				? '此标签页还有未处理的内容。请先返回草稿、保存修改或结束录音，再刷新。'
				: 'This tab has unfinished work. Return to your draft, save edits or finish recording before reloading.'}
		</p>
	{:else if !online}<p>
			{#if unreachable}
				{zh
					? '暂时连不上服务器，已保留当前页面。请检查网络后重试。'
					: 'Server unreachable. Your page is still open. Check your connection and try again.'}
			{:else}
				{zh
					? '设备显示离线。点击后先检查连接，连通后再刷新。'
					: 'Your device reports it is offline. We’ll check the connection before reloading.'}
			{/if}
		</p>
	{:else}<p>
			{zh
				? '部分页面文件未能加载。可以手动刷新，或在新标签页重试并保留此标签页。'
				: 'Some page files did not load. Reload this page, or try in a new tab to keep this one open.'}
		</p>{/if}
	<div class="actions">
		<button class="action solid" onclick={reload} aria-disabled={checking}>
			<RefreshCw size={16} />{checking
				? zh
					? '正在检查连接…'
					: 'Checking connection…'
				: zh
					? '刷新此页面'
					: 'Reload this page'}
		</button>
		{#if currentPage}<a class="action frame" href={currentPage} target="_blank" rel="noopener noreferrer">
				{zh ? '在新标签页打开' : 'Open in a new tab'}
			</a>{/if}
	</div>
</div>

<style>
	.actions {
		display: flex;
		flex-wrap: wrap;
		justify-content: center;
		gap: 0.5rem;
	}
</style>
