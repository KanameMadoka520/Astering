<script lang="ts">
	import { localize } from '../i18n/messages.svelte'
	import { openView } from '../core/viewLoader'
	import { tick, onMount } from 'svelte'
	import { recover, selectChat } from './memory'
	import type { Session } from '../core/session'
	import { joinTaskLayer } from '../core/taskLayer'
	import type { Navigation } from '../core/navigation.svelte'
	import { movableLauncher } from './launcher'
	import portrait from './portrait'
	import { bindPanel, monitor, type Activity } from './companion'
	let {
		session,
		lang,
		nav,
		dockHost,
	}: { session: Session; lang: 'zh-CN' | 'en'; nav: Navigation; dockHost?: HTMLElement } = $props()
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
	let preferredTop = $state<number>()
	const movable = movableLauncher(
		(top) => (preferredTop = top),
		() => preferredTop,
	)
	let hint = $derived(
		zh ? '上下拖动或按 ↑ ↓ 移动，Home 复位' : 'Drag vertically or use ↑ and ↓. Home resets the position.',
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
	function load() {
		panel = openView('conversations/Dock', () => import('./Dock.svelte'))
	}
	function show() {
		if (!panel) load()
		open = true
	}
	$effect(() => {
		if (full) return
		return bindPanel(session, {
			showChat(next) {
				select(next)
				show()
			},
			minimize,
		})
	})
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
	$effect(() => {
		const node = anchor
		const home = node?.parentElement
		if (!node || !home || full) return
		if (nav.current.task) return joinTaskLayer(node, home, !open)
		// Keep the existing launcher and its accessible keyboard shortcuts, but
		// reserve a place in the toolbar instead of obscuring card drag handles.
		if (!dockHost || open) return
		dockHost.append(node)
		return () => {
			if (node.parentElement !== home) home.append(node)
		}
	})
</script>

<div class="ar-holder">
	<div class="ar-anchor" bind:this={anchor}>
		{#if !full}
			{#if panel}
				{#await panel}
					{#if open}<button
							class="ar-open"
							aria-label={zh ? '取消加载' : 'Cancel loading'}
							onclick={minimize}
						>
							…
						</button>{/if}
				{:then content}
					<content.default {session} {lang} {nav} {minimize} {expand} visible={open} dock={{ id, select }} />
				{:catch}
					{#if open}<div class="ar-error" role="alert">
							{zh ? '浮窗加载失败' : 'Panel failed to load'}<button class="action" onclick={load}>
								{localize('sharing.retry', zh ? '重试' : 'Retry')}
							</button><button class="action" onclick={minimize}>{localize('misc.close', zh ? '关闭' : 'Close')}</button>
						</div>{/if}
				{/await}
			{/if}
			{#if !open}
				<button
					class={['ar-open', { positioned: preferredTop !== undefined }]}
					title={[label, description, hint].filter(Boolean).join(' · ')}
					aria-keyshortcuts="ArrowUp ArrowDown Home"
					style:--preferred-top={preferredTop === undefined ? undefined : preferredTop + 'px'}
					{@attach movable}
					aria-label={label}
					aria-describedby={description ? 'ar-companion-activity ar-drag-help' : 'ar-drag-help'}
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
					<span id="ar-drag-help" hidden>{hint}</span>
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
	.ar-anchor {
		display: contents;
	}
	:global(body:has([data-guide-overlay][open])) .ar-anchor {
		visibility: hidden;
	}
	.ar-open,
	.ar-error {
		position: fixed;
		z-index: 64;
		bottom: min(max(var(--ar-footer, 0px), 78px + env(safe-area-inset-bottom, 0px)), 100dvh - 106px);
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
	.ar-open.positioned {
		top: clamp(52px, var(--preferred-top), calc(100dvh - 56px - env(safe-area-inset-bottom, 0px)));
		bottom: auto;
	}
	.ar-open {
		touch-action: none;
		user-select: none;
	}
	.ar-open img {
		pointer-events: none;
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
			bottom: min(max(var(--ar-footer, 0px), 74px + env(safe-area-inset-bottom, 0px)), 100dvh - 106px);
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
	:global(.board-companion) .ar-open:not(.positioned),
	:global(dialog.detail .inside > header) .ar-open:not(.positioned) {
		position: relative;
		inset: auto;
		width: 44px;
		height: 44px;
		flex: none;
		border: 0;
		background: transparent;
		box-shadow: none;
		z-index: auto;
	}
	:global(.board-companion) .ar-open:not(.positioned) img,
	:global(dialog.detail .inside > header) .ar-open:not(.positioned) img {
		width: 34px;
		height: 34px;
		border: 1px solid var(--ink);
		background: linear-gradient(125deg, var(--surface) 30%, var(--accent));
	}
	:global(.board-companion) .ar-status,
	:global(dialog.detail .inside > header) .ar-status {
		width: 10px;
		height: 10px;
		overflow: hidden;
		padding: 0;
		color: transparent !important;
		right: 2px;
		top: 3px;
		border: 1px solid var(--ink);
		border-radius: 50%;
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
