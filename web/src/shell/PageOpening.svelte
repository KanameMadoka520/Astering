<script lang="ts">
	import { localize } from '../i18n/messages.svelte'
	import { onDestroy } from 'svelte'
	import { ArrowRight, CloudOff, RotateCcw, X, ExternalLink } from '@lucide/svelte'
	import type { Navigation } from '../core/navigation.svelte'
	import type { Session } from '../core/session'
	import { viewPageReachable } from '../core/viewAssets'
	import { hasViewFailures, recoverViewAssets } from '../core/viewLoader'
	import { chatTransfer } from '../core/chatGuard'
	import { showSeparateTabLink } from './separateTab'
	import { pages, type PagePath } from './pages'

	let { nav, zh, session }: { nav: Navigation; zh: boolean; session: Session } = $props()
	const signal = $derived(session.signal)
	// Android opens same-site target=_blank links in this WebView.
	const singleWindow = !showSeparateTabLink()
	type Attempt = { path: PagePath; label: string; from: URL; tries: number; arrived?: () => void }
	let current = $state.raw<Attempt>()
	let status = $state<'quiet' | 'slow' | 'failed'>('quiet')
	let online = $derived(session.site.online)
	let phase = $state<'idle' | 'confirm' | 'preparing' | 'blocked'>('idle')
	let restoring = $state(false)
	let prepared = $state<'ready' | 'failed'>()
	let repair: AbortController | undefined
	let wait: number | undefined
	let limit: number | undefined
	function clear() {
		window.clearTimeout(wait)
		window.clearTimeout(limit)
	}
	export function cancel() {
		clear()
		repair?.abort()
		repair = undefined
		restoring = false
		prepared = undefined
		nav.preparingPage = false
		phase = 'idle'
		current = undefined
		status = 'quiet'
	}
	function valid(ticket: Attempt) {
		return current === ticket && ticket.from === nav.url && !signal.aborted && status !== 'failed'
	}
	function failed(ticket: Attempt) {
		if (!valid(ticket)) return
		clear()
		nav.preparingPage = false
		status = 'failed'
	}
	export function open(path: PagePath, label: string, arrived?: () => void) {
		const from = nav.url
		const previous = current
		if (previous?.from === from && previous.path === path && status !== 'failed') return
		cancel()
		if (signal.aborted || from.href === new URL(path, from).href) return
		const tries = previous?.from === from && previous.path === path ? previous.tries + 1 : 1
		const ticket = { path, label, from, tries, arrived }
		nav.preparingPage = true
		current = ticket
		// Warm pages usually arrive before the first paint. Slow or abandoned
		// imports cannot send the user to a different route after seeing an error.
		wait = window.setTimeout(() => {
			if (valid(ticket)) status = 'slow'
		}, 180)
		limit = window.setTimeout(() => failed(ticket), 20000)
		const enter = () => {
			if (!valid(ticket)) return
			cancel()
			// The non-modal voice panel follows us across pages. Keep
			// blocking a late import behind any other open dialog.
			if (document.querySelector('dialog[open]:not([data-follows-navigation])')) return
			nav.go(path)
			if (nav.url !== from) ticket.arrived?.()
		}
		// Respect an explicit retry even when the browser's network hint
		// remains offline on a reachable private deployment.
		const module = pages[path](ticket.tries > 1)
		// Avoid combining the phone menu's modal focus restoration and page
		// construction into one uninterrupted task on slower touch devices.
		if (arrived && !(module instanceof Promise)) window.setTimeout(enter, 0)
		else void Promise.resolve<unknown>(module).then(enter, () => failed(ticket))
	}
	let problem = $derived(status === 'failed')
	const transfer = $derived(
		problem && current && current.tries > 1 ? chatTransfer(session, nav.url) : undefined,
	)
	const confirming = $derived(!!transfer && (phase === 'confirm' || phase === 'preparing'))
	async function refresh() {
		if (!current || !transfer || restoring || phase === 'preparing') return
		if (phase !== 'confirm') {
			phase = 'confirm'
			return
		}
		const ticket = current,
			owner = session
		phase = 'preparing'
		const valid = () =>
			current === ticket &&
			ticket.from === nav.url &&
			session === owner &&
			!owner.signal.aborted &&
			phase === 'preparing' &&
			nav.clean()
		const restore = new AbortController()
		repair = restore
		const request = AbortSignal.any([owner.signal, restore.signal])
		if (!online && !(await viewPageReachable(request))) {
			if (repair === restore) {
				repair = undefined
				phase = 'blocked'
			}
			return
		}
		if (valid()) await recoverViewAssets(request)
		if (repair === restore) repair = undefined
		if (!valid()) {
			if (current === ticket) phase = 'blocked'
			return
		}
		const cancelRefresh = await transfer(valid)
		if (!cancelRefresh || !valid() || !nav.canReload()) {
			cancelRefresh?.()
			if (current === ticket) phase = 'blocked'
			return
		}
		try {
			location.reload()
		} catch {
			cancelRefresh()
			phase = 'blocked'
		}
	}
	async function restoreFiles(inNewTab: boolean) {
		const ticket = current
		if (!ticket || restoring) return
		const controller = (repair = new AbortController())
		const request = AbortSignal.any([signal, controller.signal])
		restoring = true
		prepared = undefined
		try {
			const recovered = await recoverViewAssets(request)
			if (request.aborted || current !== ticket || nav.url !== ticket.from) return
			if (inNewTab) prepared = recovered ? 'ready' : 'failed'
			else if (recovered || online) open(ticket.path, ticket.label, ticket.arrived)
		} finally {
			if (controller === repair) {
				repair = undefined
				restoring = false
			}
		}
	}
	function newTab(event: MouseEvent) {
		if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
		if (!restoring && (prepared || !hasViewFailures())) {
			cancel()
			return
		}
		event.preventDefault()
		void restoreFiles(true)
	}
	onDestroy(cancel)
	$effect(() => {
		if (current && nav.url !== current.from) cancel()
	})
	$effect(() => {
		if (!current) return
		function key(event: KeyboardEvent) {
			if (
				event.key !== 'Escape' ||
				event.defaultPrevented ||
				event.isComposing ||
				document.querySelector('dialog[open]')
			)
				return
			event.preventDefault()
			cancel()
		}
		// An edit made while waiting is a stronger signal than a prior click.
		const input = () => {
			if (status !== 'failed' || repair) cancel()
			else if (phase !== 'preparing') phase = 'idle'
		}
		window.addEventListener('keydown', key)
		window.addEventListener('input', input, true)
		signal.addEventListener('abort', cancel)
		return () => {
			window.removeEventListener('keydown', key)
			window.removeEventListener('input', input, true)
			signal.removeEventListener('abort', cancel)
		}
	})
</script>

{#if current && status !== 'quiet'}
	<section
		data-navigation-state={status}
		aria-label={zh ? '切换页面' : 'Page navigation'}
		class={{ problem }}
	>
		<div class="summary">
			<span class="sign">
				{#if problem}<CloudOff size={19} />{:else}<ArrowRight class="flow-icon" size={19} />{/if}
			</span>
			<div role="status" aria-atomic="true">
				<strong>
					{#if confirming}{zh ? '保留草稿并刷新此页？' : 'Reload this page with your draft?'}
					{:else}{problem ? (zh ? '暂时打不开' : 'Couldn’t open') : zh ? '正在打开' : 'Opening'} · {current.label}{/if}
				</strong>
				{#if restoring}<p>{zh ? '正在恢复资源…' : 'Restoring files…'}</p>
				{:else if prepared === 'ready'}<p>
						{zh ? '资源已恢复，点击在新标签页打开。' : 'Files restored. Open in a new tab to continue.'}
					</p>
				{:else if prepared === 'failed'}<p>
						{zh
							? '部分资源仍不可用。可在新标签页继续重试。'
							: 'Some files are still unavailable. You can try opening them in a new tab.'}
					</p>
				{:else if problem && (!online || (!confirming && phase !== 'blocked'))}<p>
						{!online
							? zh
								? '设备显示离线。可尝试重新打开页面。'
								: 'Your device reports it is offline. You can try opening the page again.'
							: current.tries > 1 && !singleWindow
								? zh
									? '页面资源仍不可用。可在新标签页打开，当前输入会留在这里。'
									: 'Page files are still unavailable. Open a new tab to keep your work here.'
								: zh
									? '页面资源未下载完，当前内容已保留。'
									: 'Some files didn’t load. Your work is still here.'}
					</p>{/if}
			</div>
			<button
				class="icon-key"
				onclick={cancel}
				aria-label={zh ? '留在此页' : 'Stay here'}
				title={zh ? '留在此页' : 'Stay here'}
			>
				<X size={18} />
			</button>
		</div>
		{#if problem}
			<div class="actions">
				{#if transfer && phase !== 'idle'}
					<p class="notice" role="status">
						{phase === 'blocked'
							? singleWindow
								? zh
									? '暂时无法安全保留草稿，请留在本页。'
									: 'Could not preserve your draft safely. Stay on this page.'
								: zh
									? '暂时无法安全保留草稿，请留在本页或打开新标签页。'
									: 'Could not preserve your draft safely. Stay here or open a new tab.'
							: zh
								? '仅将本条文字加密暂存于当前标签页，3 分钟内可恢复一次。刷新后请核对模型与权限。'
								: 'Keep just this text encrypted in this tab for one reload within 3 minutes. Review the model and permissions afterwards.'}
					</p>
				{/if}
				{#if current.tries <= 2 && !confirming}
					<button class="action solid" onclick={() => restoreFiles(false)} aria-disabled={restoring}>
						<RotateCcw size={15} />{zh ? '重试打开页面' : 'Retry navigation'}
					</button>
				{/if}
				{#if current.tries > 1}
					{#if confirming}
						<button class="action frame" onclick={() => (phase = 'idle')} disabled={phase === 'preparing'}>
							{localize('misc.cancel', zh ? '取消' : 'Cancel')}
						</button>
					{/if}
					{#if transfer}
						<button
							class={['action', { solid: confirming }]}
							disabled={restoring || phase === 'preparing'}
							onclick={refresh}
							data-carry-chat
						>
							{phase === 'preparing'
								? zh
									? '正在保留草稿…'
									: 'Saving draft…'
								: phase === 'confirm'
									? zh
										? '确认保留文字并刷新'
										: 'Keep text and reload'
									: zh
										? '保留草稿并刷新…'
										: 'Reload with draft…'}
						</button>
					{/if}
					{#if !confirming && !singleWindow}<a
							class="action frame"
							target="_blank"
							rel="noopener noreferrer"
							href={current.path}
							onclick={newTab}
							aria-disabled={restoring}
						>
							<ExternalLink size={15} />{zh ? '新标签页打开' : 'Open in new tab'}
						</a>{/if}
				{/if}
			</div>
		{/if}
	</section>
{/if}

<style>
	section {
		position: fixed;
		z-index: 65;
		top: calc(3.55rem + env(safe-area-inset-top));
		inset-inline: 0;
		margin-inline: auto;
		width: fit-content;
		max-width: min(26rem, 100% - 1rem);
		max-height: calc(100dvh - 4.5rem - env(safe-area-inset-top) - env(safe-area-inset-bottom));
		overflow: auto;
		overscroll-behavior: contain;
		background: var(--surface);
		color: var(--ink);
		border: 1px solid var(--ink);
		border-inline-start: 4px solid var(--blue);
		box-shadow: 0 6px 22px #0002;
	}
	/* Keep navigation feedback and its cancel button reachable beneath a
	   persistent top-of-screen microphone, including a failed lazy import. */
	:global(#app:has(dialog[open][data-follows-navigation])) section {
		top: auto;
		bottom: calc(0.65rem + env(safe-area-inset-bottom));
		max-height: 46dvh;
		z-index: 96;
	}
	.summary {
		display: flex;
		align-items: center;
		gap: 0.65rem;
		padding: 0.3rem 0.3rem 0.3rem 0.6rem;
	}
	.sign {
		display: grid;
		place-items: center;
		width: 30px;
		height: 30px;
		flex: none;
		color: #181919;
		background: var(--accent);
	}
	.summary div {
		flex: auto;
		min-width: 0;
		overflow-wrap: anywhere;
		line-height: 1.35;
	}
	strong {
		font-size: 0.875rem;
	}
	p {
		font-size: 0.82rem;
		margin: 0.25rem 0;
	}
	.problem .summary {
		align-items: flex-start;
	}
	.problem {
		width: min(26rem, 100% - 1rem);
	}
	.problem .sign {
		margin-top: 0.25rem;
	}
	.problem .summary div {
		padding-top: 0.28rem;
	}
	.icon-key {
		min-width: 44px;
		min-height: 44px;
	}
	.actions {
		display: flex;
		flex-wrap: wrap;
		justify-content: flex-end;
		gap: 0.5rem;
		padding: 0.2rem 0.65rem 0.65rem;
	}
	.notice {
		width: 100%;
		line-height: 1.45;
	}
	.actions .action {
		min-height: 44px;
		white-space: normal;
	}
	@media (prefers-reduced-motion: no-preference) {
		section {
			animation: appear 0.12s ease-out;
		}
		@keyframes appear {
			from {
				opacity: 0;
				translate: 0 -4px;
			}
		}
	}
</style>
