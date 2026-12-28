<script lang="ts">
	import { RefreshCw } from '@lucide/svelte'
	import type { Navigation } from '../core/navigation.svelte'
	let { zh, nav }: { zh: boolean; nav: Navigation } = $props()
	let online = $state(navigator.onLine)
	let unsaved = $state(false)
	// Browser module maps can remember a failed import until the document is replaced.
	// Never trigger a reload from a failed asset or on network changes alone.
	function reload() {
		if (!online || !navigator.onLine) return
		unsaved = !nav.canReload()
		if (!unsaved) location.reload()
	}
</script>

<svelte:window bind:online />

<div class="stage" role="status" data-module-issue>
	<p>{zh ? '此页面的部分资源未能加载。' : 'Some files for this page could not be loaded.'}</p>
	{#if !online}<p>
			{zh ? '当前离线。恢复网络后可以刷新页面。' : 'You are offline. Reconnect before reloading.'}
		</p>
	{:else if unsaved}<p>
			{zh
				? '请先处理未发送的消息、保存修改或结束录音，再刷新页面。'
				: 'Check unsent messages, save edits or finish recording before reloading.'}
		</p>
	{:else}<p>
			{zh
				? '请确认网络正常，保存好当前工作后再刷新。'
				: 'Check your connection and save your work before reloading.'}
		</p>{/if}
	<button class="action solid" onclick={reload} disabled={!online}>
		<RefreshCw size={16} />{zh ? '刷新此页面' : 'Reload this page'}
	</button>
</div>
