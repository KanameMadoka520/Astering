<script lang="ts">
	import { RefreshCw } from '@lucide/svelte'
	import { onDestroy } from 'svelte'
	import type { Navigation } from '../core/navigation.svelte'
	let { zh, nav }: { zh: boolean; nav: Navigation } = $props()
	let online = $state(navigator.onLine)
	let unsaved = $state(false)
	let checking = $state(false)
	let unreachable = $state(false)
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
	<p>{zh ? '此页面的部分资源未能加载。' : 'Some files for this page could not be loaded.'}</p>
	{#if unsaved}<p>
			{zh
				? '请先处理未发送的消息、保存修改或结束录音，再刷新页面。'
				: 'Check unsent messages, save edits or finish recording before reloading.'}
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
				? '请确认网络正常，保存好当前工作后再刷新。'
				: 'Check your connection and save your work before reloading.'}
		</p>{/if}
	<button class="action solid" onclick={reload} disabled={checking}>
		<RefreshCw size={16} />{checking
			? zh
				? '正在检查连接…'
				: 'Checking connection…'
			: zh
				? '刷新此页面'
				: 'Reload this page'}
	</button>
</div>
