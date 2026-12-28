<script lang="ts">
	import { RefreshCw, X } from '@lucide/svelte'
	import type { Snippet } from 'svelte'
	import { version } from '../../package.json'
	import type { Navigation } from '../core/navigation.svelte'
	import { activateWorker, waitingWorker, workerVersion } from './worker'
	import { newer, published } from './release'
	let { zh, nav, enabled, children }: { zh: boolean; nav: Navigation; enabled: boolean; children?: Snippet } =
		$props()
	let available = $state<string>(),
		ignored = $state<string>(),
		dirty = $state(false),
		unverified = $state(false),
		applying = $state(false)
	let checking: AbortController | undefined
	let stop: AbortSignal | undefined
	let fromWorker = false
	function offer(release?: string, worker = false) {
		fromWorker = worker
		available = release
		dirty = unverified = false
	}
	$effect(() => {
		if (!enabled) return
		const active = new AbortController()
		stop = active.signal
		const watch = { signal: active.signal }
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
					offer(newer(version, reported) ? reported : undefined, true)
					return
				}
				if (fromWorker) offer()
				if (includeMarker && !signal.aborted) {
					const value = await published(version, signal)
					if (!signal.aborted) offer(value)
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
			offer()
			clearTimeout(timer)
		}
	})
	async function refresh() {
		if (applying || !available || !stop || stop.aborted || !navigator.onLine) return
		unverified = false
		dirty = !nav.canReload()
		if (dirty) return
		const address = location.href,
			expected = available,
			requiresWorker = fromWorker,
			signal = stop
		const active = () =>
			!signal.aborted &&
			location.href === address &&
			ignored !== expected &&
			navigator.onLine &&
			!document.hidden
		applying = true
		try {
			const worker = await waitingWorker()
			const checked = worker
				? await workerVersion(worker, signal)
				: !requiresWorker
					? await published(version, signal)
					: undefined
			if (!active() || available !== expected) return
			dirty = !nav.canReload()
			if (dirty) return
			if (checked !== expected || (worker && !(await activateWorker(worker, signal)))) {
				if (active() && available === expected) unverified = true
				return
			}
			// A controllerchange may already have cleared the prompt. Never
			// discard work started while the service worker was being activated.
			if (!active() || (available && available !== expected)) return
			dirty = !nav.canReload()
			if (!dirty) location.reload()
		} catch {
			if (active() && available === expected) unverified = true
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
				</small>
			{:else if unverified}
				<small>
					{zh
						? '暂时无法确认更新，当前页面已保留。请稍后再试。'
						: 'Could not verify the update. This page is unchanged. Try again later.'}
				</small>
			{/if}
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
