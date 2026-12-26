<script lang="ts">
	import { tick, onMount } from 'svelte'
	import { recover, selectChat } from './memory'
	import type { Session } from '../core/session'
	import type { Navigation } from '../core/navigation.svelte'
	import portrait from './arona.png'
	import { monitor, type Activity } from './companion'
	let { session, lang, nav }: { session: Session; lang: 'zh-CN' | 'en'; nav: Navigation } = $props()
	let full = $derived(nav.current.name === 'ai')
	let open = $state(false)
	let id = $state('')
	let activity = $state<Activity>('')
	let launcher = $state<HTMLButtonElement>()
	let anchor = $state<HTMLDivElement>()
	let zh = $derived(lang === 'zh-CN')
	let label = $derived(zh ? '打开阿罗娜浮窗' : 'Open Arona panel')
	let description = $derived(
		activity === 'working'
			? zh
				? '工作中'
				: 'Working'
			: activity === 'waiting'
				? zh
					? '等待你处理'
					: 'Waiting for you'
				: activity === 'unread'
					? zh
						? '有新回复'
						: 'New reply'
					: '',
	)
	let panel = $state.raw<Promise<typeof import('./Dock.svelte')>>()
	function select(next: string) {
		id = next
		selectChat(session, next)
	}
	onMount(() => {
		let alive = true
		void recover(session, (next) => {
			if (alive && !full && !id) id = next
		}).catch(() => {})
		return () => {
			alive = false
		}
	})
	function show() {
		panel = import('./Dock.svelte')
		open = true
	}
	function minimize() {
		open = false
		void tick().then(() => launcher?.focus({ preventScroll: true }))
	}
	function expand() {
		const url = new URL('/ai', location.href)
		if (id) url.searchParams.set('chat', id)
		const p = nav.current.project
		if (p && Number.isSafeInteger(p) && p > 0) url.searchParams.set('project', String(p))
		nav.go(url.href)
	}
	$effect(() => {
		if (!full) return
		select(nav.url.searchParams.get('chat') ?? '')
		open = false
	})
	$effect(() =>
		monitor(session, id, (value) => {
			activity = value
		}),
	)
	// The task drawer uses showModal(). Keep this same mounted subtree inside
	// that native top layer, never above approval or confirmation dialogs.
	$effect(() => {
		const task = nav.current.task
		const node = anchor
		const home = node?.parentElement
		if (!node || !home || !task || full) return
		const abort = new AbortController()
		const watcher = new MutationObserver(move)
		function move() {
			const detail = document.querySelector<HTMLDialogElement>('dialog.detail[open]')
			if (!detail) return
			watcher.disconnect()
			detail.append(node!)
			detail.addEventListener('close', restore, { once: true, signal: abort.signal })
		}
		function restore() {
			if (node!.parentElement !== home) home!.append(node!)
		}
		watcher.observe(document.body, {
			subtree: true,
			childList: true,
			attributes: true,
			attributeFilter: ['open'],
		})
		move()
		return () => {
			watcher.disconnect()
			abort.abort()
			restore()
		}
	})
</script>

<div class="ar-holder">
	<div bind:this={anchor}>
		{#if !full}
			{#if open && panel}
				{#await panel}
					<button class="ar-open" aria-label={zh ? '取消加载' : 'Cancel loading'} onclick={minimize}>
						…
					</button>
				{:then content}
					<content.default {session} {lang} {nav} {minimize} {expand} dock={{ id, select }} />
				{:catch}
					<div class="ar-error" role="alert">
						{zh ? '浮窗加载失败' : 'Panel failed to load'}<button class="action" onclick={show}>
							{zh ? '重试' : 'Retry'}
						</button><button class="action" onclick={minimize}>{zh ? '关闭' : 'Close'}</button>
					</div>
				{/await}
			{:else}
				<button
					class="ar-open"
					title={description ? label + ' · ' + description : label}
					aria-label={label}
					aria-describedby={description ? 'ar-companion-activity' : undefined}
					aria-haspopup="dialog"
					onclick={show}
					bind:this={launcher}
				>
					<img
						src={portrait}
						width="36"
						height="36"
						alt=""
						draggable="false"
						loading="lazy"
						decoding="async"
						fetchpriority="low"
					/>
					{#if description}<span class={['ar-status', activity]} id="ar-companion-activity" role="status">
							{description}
						</span>{/if}
				</button>
			{/if}
		{/if}
	</div>
</div>

<style>
	.ar-holder,
	.ar-holder > div {
		display: contents;
	}
	.ar-open,
	.ar-error {
		position: fixed;
		z-index: 64;
		bottom: max(16px, env(safe-area-inset-bottom));
		right: max(17px, env(safe-area-inset-right));
		display: flex;
		align-items: center;
		gap: 6px;
		border: 1px solid var(--ink);
		background: var(--surface);
		color: var(--ink);
		box-shadow: 0 6px 24px #151c2840;
	}
	.ar-error {
		padding: 10px;
	}
	.ar-open {
		width: 48px;
		height: 48px;
		justify-content: center;
		border-radius: 50%;
		padding: 0;
		cursor: pointer;
		background: linear-gradient(125deg, var(--surface) 30%, var(--accent));
	}
	.ar-open img {
		object-fit: cover;
		object-position: center 20%;
		border-radius: 50%;
	}
	.ar-status {
		pointer-events: none;
		position: absolute;
		right: calc(100% + 6px);
		background: var(--ink);
		color: var(--surface);
		font-size: 0.72rem;
		font-weight: 650;
		white-space: nowrap;
		border-left: 3px solid var(--accent);
		padding: 4px 8px;
	}
	.ar-status.unread,
	.ar-status.waiting {
		background: var(--accent);
		color: #171819;
		border-color: var(--ink);
	}
	@media (max-width: 760px) {
		.ar-open {
			right: 7px;
			bottom: calc(74px + env(safe-area-inset-bottom));
			height: 44px;
			width: 44px;
		}
		.ar-status {
			width: 10px;
			height: 10px;
			overflow: hidden;
			padding: 0;
			color: transparent !important;
			right: 0;
			top: 0;
			border: 1px solid var(--ink);
			border-radius: 50%;
		}
	}
	@media (prefers-reduced-motion: no-preference) {
		.ar-open {
			transition: transform 130ms;
		}
		.ar-open:active {
			transform: scale(0.94);
		}
	}
	@media print {
		.ar-open,
		.ar-error {
			display: none;
		}
	}
</style>
