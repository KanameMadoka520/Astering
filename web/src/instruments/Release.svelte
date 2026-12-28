<script lang="ts">
	import { RefreshCw, X } from '@lucide/svelte'
	import type { Snippet } from 'svelte'
	import { version } from '../../package.json'
	import type { Navigation } from '../core/navigation.svelte'
	import { waitingWorker, workerVersion } from './worker'
	import { newer, published } from './release'
	let { zh, nav, enabled, children }: { zh: boolean; nav: Navigation; enabled: boolean; children?: Snippet } =
		$props()
	let available = $state<string>(),
		ignored = $state<string>(),
		dirty = $state(false),
		applying = $state(false)
	let checking: AbortController | undefined
	let stop: AbortSignal | undefined
	$effect(() => {
		if (!enabled) return
		const active = new AbortController()
		stop = active.signal
		const watch = { signal: active.signal }
		let fromWorker = false
		async function inspect(includeMarker: boolean) {
			checking?.abort()
			const request = (checking = new AbortController())
			const signal = request.signal
			try {
				const waiting = await waitingWorker()
				if (signal.aborted) return
				if (waiting) {
					const reported = await workerVersion(waiting, signal)
					if (signal.aborted || waiting.state !== 'installed') return
					if (reported) {
						fromWorker = true
						available = newer(version, reported) ? reported : undefined
						return
					}
				}
				if (fromWorker) available = undefined
				fromWorker = false
				if (includeMarker && !signal.aborted) {
					const value = await published(version, signal)
					if (!signal.aborted) available = value
				}
			} catch {
				/* Keep the current client usable on intermittent connections. */
			}
		}
		const changed = () => {
			if (!document.hidden && navigator.onLine) void inspect(false)
		}
		document.addEventListener('astering:worker-changed', changed, watch)
		document.addEventListener('swUpdated', changed, watch)
		try {
			navigator.serviceWorker?.addEventListener('controllerchange', changed, watch)
		} catch {
			/* An embedded browser may block access to the controller. */
		}
		changed()
		let next = Date.now() + 6000
		let timer: number | undefined
		const schedule = () => {
			clearTimeout(timer)
			if (active.signal.aborted || document.hidden || !navigator.onLine) return
			timer = window.setTimeout(
				async () => {
					next = Date.now() + 15 * 60_000
					await inspect(true)
					schedule()
				},
				Math.max(0, next - Date.now()),
			)
		}
		schedule()
		document.addEventListener('visibilitychange', schedule, watch)
		document.addEventListener('visibilitychange', changed, watch)
		return () => {
			active.abort()
			checking?.abort()
			available = undefined
			clearTimeout(timer)
		}
	})
	async function refresh() {
		if (applying || !available || !stop || stop.aborted) return
		dirty = !nav.canReload()
		if (dirty) return
		const address = location.href,
			expected = available,
			signal = stop
		applying = true
		try {
			const worker = await waitingWorker()
			const matching = worker && (await workerVersion(worker, signal)) === expected
			dirty = !nav.canReload()
			if (
				dirty ||
				signal.aborted ||
				available !== expected ||
				ignored === expected ||
				location.href !== address
			)
				return
			if (worker && matching && worker.state === 'installed') worker.postMessage('skipWaiting')
			location.reload()
		} finally {
			applying = false
		}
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
		<button class="action" onclick={refresh} disabled={applying}>
			<RefreshCw size={15} />{zh ? '刷新' : 'Reload'}
		</button>
		<button class="icon-key" onclick={() => (ignored = available)} aria-label={zh ? '稍后' : 'Later'}>
			<X size={17} />
		</button>
	</div>
{:else if enabled}
	{@render children?.()}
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
