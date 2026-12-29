<script lang="ts">
	import { RefreshCw } from '@lucide/svelte'
	import { onDestroy } from 'svelte'
	import { viewPageReachable } from '../core/viewAssets'
	import { hasViewFailures, recoverViewAssets } from '../core/viewLoader'
	import type { Navigation } from '../core/navigation.svelte'
	import { showSeparateTabLink } from './separateTab'
	let { zh, nav }: { zh: boolean; nav: Navigation } = $props()
	const singleWindow = !showSeparateTabLink()
	let online = $state(navigator.onLine)
	let unsaved = $state(false)
	let checking = $state(false)
	let unreachable = $state(false)
	let prepared = $state<'ready' | 'failed'>()
	let currentPage = $derived(
		!singleWindow && nav.url.origin === location.origin ? nav.url.origin + nav.url.pathname + nav.url.search : undefined,
	)
	let probe: AbortController | undefined
	onDestroy(() => probe?.abort())
	async function retry(inNewTab: boolean) {
		if (checking) return
		unsaved = !inNewTab && !nav.canReload()
		if (unsaved) return
		const from = nav.url
		const controller = (probe = new AbortController())
		checking = true
		unreachable = false
		prepared = undefined
		try {
			// A browser can report offline while a private origin is available.
			if ((!online || !navigator.onLine) && !(await viewPageReachable(controller.signal))) {
				unreachable = true
				return
			}
			if (controller.signal.aborted || from !== nav.url) return
			if (!inNewTab && (unsaved = !nav.canReload())) return
			const restored = await recoverViewAssets(controller.signal)
			if (controller.signal.aborted || from !== nav.url) return
			if (inNewTab) prepared = restored ? 'ready' : 'failed'
			else if (!(unsaved = !nav.canReload())) location.reload()
		} finally {
			probe = undefined
			checking = false
		}
	}
	function newTab(event: MouseEvent) {
		if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
		if (!checking && (prepared || !hasViewFailures())) return
		event.preventDefault()
		void retry(true)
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
	{:else if prepared === 'ready'}<p>
			{zh ? '资源已恢复，点击在新标签页打开。' : 'Files restored. Open in a new tab to continue.'}
		</p>
	{:else if prepared === 'failed'}<p>
			{zh
				? '部分资源仍不可用。可在新标签页继续重试。'
				: 'Some files are still unavailable. You can try opening them in a new tab.'}
		</p>
	{:else if unreachable}<p>
			{zh
				? '暂时连不上服务器，已保留当前页面。请检查网络后重试。'
				: 'Server unreachable. Your page is still open. Check your connection and try again.'}
		</p>
	{:else if !online}<p>
			{zh
				? '设备显示离线。点击后先检查连接。'
				: 'Your device reports it is offline. We’ll check the connection when you choose an action.'}
		</p>
	{:else if singleWindow}<p>
			{zh
				? '部分页面文件未能加载。保存当前内容后，可以手动刷新。'
				: 'Some page files did not load. Save any unfinished work before reloading.'}
		</p>
	{:else}<p>
			{zh
				? '部分页面文件未能加载。可以手动刷新，或在新标签页重试并保留此标签页。'
				: 'Some page files did not load. Reload this page, or try in a new tab to keep this one open.'}
		</p>{/if}
	<div class="actions">
		<button class="action solid" onclick={() => retry(false)} aria-disabled={checking}>
			<RefreshCw size={16} />{checking
				? zh
					? '正在恢复资源…'
					: 'Restoring files…'
				: zh
					? '刷新此页面'
					: 'Reload this page'}
		</button>
		{#if currentPage}<a
				class="action frame"
				href={currentPage}
				target="_blank"
				rel="noopener noreferrer"
				onclick={newTab}
				aria-disabled={checking}
			>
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
