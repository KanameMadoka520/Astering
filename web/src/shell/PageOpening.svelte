<script lang="ts">
	import { onDestroy } from 'svelte'
	import { ArrowRight, CloudOff, RotateCcw, X, ExternalLink } from '@lucide/svelte'
	import type { Navigation } from '../core/navigation.svelte'
	import { pages, type PagePath } from './pages'

	let { nav, zh, signal }: { nav: Navigation; zh: boolean; signal: AbortSignal } = $props()
	type Attempt = { path: PagePath; label: string; from: URL; tries: number; arrived?: () => void }
	let current = $state.raw<Attempt>()
	let status = $state<'quiet' | 'slow' | 'failed'>('quiet')
	let online = $state(navigator.onLine)
	let wait: number | undefined
	let limit: number | undefined
	function clear() {
		window.clearTimeout(wait)
		window.clearTimeout(limit)
	}
	export function cancel() {
		clear()
		current = undefined
		status = 'quiet'
	}
	function valid(ticket: Attempt) {
		return current === ticket && ticket.from === nav.url && !signal.aborted && status !== 'failed'
	}
	function failed(ticket: Attempt) {
		if (!valid(ticket)) return
		clear()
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
		current = ticket
		// Warm pages usually arrive before the first paint. Slow or abandoned
		// imports cannot send the user to a different route after seeing an error.
		wait = window.setTimeout(() => {
			if (valid(ticket)) status = 'slow'
		}, 180)
		limit = window.setTimeout(() => failed(ticket), 20000)
		void pages[path]().then(
			() => {
				if (!valid(ticket)) return
				cancel()
				if (document.querySelector('dialog[open]')) return
				nav.go(path)
				if (nav.url !== from) ticket.arrived?.()
			},
			() => failed(ticket),
		)
	}
	let problem = $derived(status === 'failed')
	function retry() {
		if (current) open(current.path, current.label, current.arrived)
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
			if (status !== 'failed') cancel()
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

<svelte:window bind:online />
{#if current && status !== 'quiet'}
	<section
		data-navigation-state={status}
		aria-label={zh ? '切换页面' : 'Page navigation'}
		class={{ problem }}
	>
		<div class="summary">
			<span class="sign">
				{#if problem}<CloudOff size={19} />{:else}<ArrowRight size={19} />{/if}
			</span>
			<div role="status" aria-atomic="true">
				<strong>
					{problem ? (zh ? '暂时打不开' : 'Couldn’t open') : zh ? '正在打开' : 'Opening'} · {current.label}
				</strong>
				{#if problem}<p>
						{!online
							? zh
								? '当前离线。联网后可以重试。'
								: 'You’re offline. Retry when reconnected.'
							: current.tries > 1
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
				{#if current.tries <= 2}
					<button class="action solid" onclick={retry} disabled={!online}>
						<RotateCcw size={15} />{zh ? '重试打开页面' : 'Retry navigation'}
					</button>
				{/if}
				{#if current.tries > 1}
					<a
						class="action frame"
						target="_blank"
						rel="noopener noreferrer"
						href={current.path}
						onclick={cancel}
					>
						<ExternalLink size={15} />{zh ? '新标签页打开' : 'Open in new tab'}
					</a>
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
