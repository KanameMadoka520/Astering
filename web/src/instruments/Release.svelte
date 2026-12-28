<script lang="ts">
	import { RefreshCw, X } from '@lucide/svelte'
	import { version } from '../../package.json'
	import type { Navigation } from '../core/navigation.svelte'
	import { waitingWorker } from './worker'
	import { published } from './release'
	let { zh, nav, enabled }: { zh: boolean; nav: Navigation; enabled: boolean } = $props()
	let available = $state<string>(),
		ignored = $state<string>(),
		dirty = $state(false)
	$effect(() => {
		if (!enabled) return
		const active = new AbortController()
		let next = Date.now() + 6000
		let timer: number | undefined
		const schedule = () => {
			clearTimeout(timer)
			if (active.signal.aborted || document.hidden || !navigator.onLine) return
			timer = window.setTimeout(
				async () => {
					next = Date.now() + 15 * 60_000
					try {
						const value = await published(version, active.signal)
						if (!active.signal.aborted) available = value
					} catch {
						/* The current client remains usable when the check fails. */
					}
					schedule()
				},
				Math.max(0, next - Date.now()),
			)
		}
		schedule()
		document.addEventListener('visibilitychange', schedule, { signal: active.signal })
		return () => {
			active.abort()
			clearTimeout(timer)
		}
	})
	async function refresh() {
		dirty = !nav.canReload()
		if (dirty) return
		const address = location.href
		const worker = await waitingWorker()
		dirty = !nav.canReload()
		if (dirty || location.href !== address) return
		if (worker?.state === 'installed') worker.postMessage('skipWaiting')
		location.reload()
	}
</script>

{#if enabled && available && available !== ignored}
	<div class="release" role="status">
		<span>
			{zh ? '网页可更新' : 'Web update'} · {version} → <b>{available}</b>
			{#if dirty}<small>
					{zh
						? '请先处理未发送的消息、保存修改或结束录音。'
						: 'Check unsent messages, save edits or finish recording before reloading.'}
				</small>{/if}
		</span>
		<button class="action" onclick={refresh}><RefreshCw size={15} />{zh ? '刷新' : 'Reload'}</button>
		<button class="icon-key" onclick={() => (ignored = available)} aria-label={zh ? '稍后' : 'Later'}>
			<X size={17} />
		</button>
	</div>
{/if}

<style>
	.release {
		display: flex;
		align-items: center;
		gap: 6px;
		flex-shrink: 0;
		padding: 0 12px;
		color: var(--ink);
		background: var(--surface);
		font-size: 0.86rem;
		border-bottom: 1px solid var(--ink);
		border-inline-start: 5px solid var(--accent);
	}
	span {
		flex: 1;
		overflow-wrap: anywhere;
	}
	button {
		flex: none;
	}
	small {
		display: block;
		color: var(--warn);
	}
	@media (max-width: 500px) {
		.release {
			padding: 0 6px;
			font-size: 0.81rem;
		}
	}
</style>
