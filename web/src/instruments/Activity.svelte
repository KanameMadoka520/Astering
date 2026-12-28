<script lang="ts">
	import { onMount } from 'svelte'
	import { ArrowDownToLine, ChevronDown, X } from '@lucide/svelte'
	import { bytes, describe, metrics, type Transfer, type Transfers } from '../core/transfers'

	let { source, zh, online }: { source: Transfers; zh: boolean; online: boolean } = $props()
	let rows = $state.raw<Transfer[]>([])
	let now = $state(0)
	let dismissed = $state(false)
	let open = $state(false)
	const details = $props.id()
	onMount(() =>
		source.subscribe((data, clock) => {
			rows = data
			now = clock
			if (!rows.length) {
				dismissed = false
				open = false
			}
		}),
	)
	const last = $derived(rows[0])
	const label = $derived(zh ? '网络活动' : 'Network activity')
	function duration(item: Transfer) {
		const seconds = Math.floor((now - item.started) / 1000)
		return seconds + (zh ? ' 秒' : ' s')
	}
	// Dialogs are in the browser top layer. Follow the active one only while
	// progress is visible, without observing the whole document for mutations.
	function layer(node: HTMLElement) {
		const parent = node.parentElement!
		const place = () => {
			const focused = document.activeElement?.closest('dialog[open]')
			const dialog = focused ?? Array.from(document.querySelectorAll('dialog[open]')).at(-1)
			// A full-page file browser keeps its toolbar and bulk actions
			// reachable even while the list request is still in flight.
			const destination =
				dialog?.querySelector(':scope > [data-network-slot]') ??
				dialog ??
				document.getElementById('page-network-slot') ??
				parent
			if (destination !== node.parentElement) destination.append(node)
		}
		$effect(() => {
			void now
			place()
		})
		return () => {
			if (node.parentElement !== parent) node.remove()
		}
	}
	function hide() {
		dismissed = true
		open = false
	}
</script>

{#snippet detail(item: Transfer)}
	{const info = $derived(metrics(item, now))}
	<span class="values">
		{#if item.received}
			<span>
				{bytes(item.received)}{#if info.total}
					/ {bytes(info.total)}{/if}
			</span>
			{#if info.percent !== undefined}<b>{info.percent}%</b>{/if}
			{#if info.rate}<span>{info.rate}</span>{/if}
		{:else}
			<span>{zh ? '等待服务器响应' : 'Waiting for server'} · {duration(item)}</span>
		{/if}
	</span>
{/snippet}
{#if online && !dismissed && last}
	<aside {@attach layer} class="network-scope" aria-label={label}>
		<div class="summary">
			<button
				type="button"
				class="expand"
				aria-controls={details}
				aria-expanded={open}
				onclick={() => (open = !open)}
			>
				<span class="symbol"><ArrowDownToLine size={17} /></span>
				<span class="stack">
					<span role="status" class="title">
						{#if open}
							{label} <b>{rows.length}</b>
						{:else}
							{describe(last, zh)}
							{#if rows.length > 1}<b>+{rows.length - 1}</b>{/if}
						{/if}
					</span>
					{#if !open}{@render detail(last)}{/if}
				</span>
				<ChevronDown size={16} />
			</button>
			<button
				type="button"
				class="dismiss"
				aria-label={zh ? '隐藏本轮网络活动' : 'Hide these transfers'}
				onclick={hide}
			>
				<X size={17} />
			</button>
		</div>
		<ol id={details} hidden={!open}>
			{#if open}
				{#each rows.slice(0, 12) as item (item.key)}
					<li>
						<div class="entry"><strong>{describe(item, zh)}</strong><span>{duration(item)}</span></div>
						{#if item.received}
							{@render detail(item)}
							{#if item.total && item.received <= item.total}
								<progress aria-label={describe(item, zh)} value={item.received} max={item.total}></progress>
							{/if}
						{:else}<span class="values">{zh ? '等待服务器响应' : 'Waiting for server'}</span>{/if}
					</li>
				{/each}
			{/if}
		</ol>
	</aside>
{/if}

<style>
	.network-scope {
		position: fixed;
		left: 50%;
		transform: translateX(-50%);
		bottom: calc(16px + env(safe-area-inset-bottom));
		width: min(360px, 100% - 24px);
		z-index: 61;
		color: var(--ink);
		background: var(--surface);
		border: 1px solid var(--ink);
		box-shadow: 4px 5px 0 rgb(0 0 0/0.11);
		display: flex;
		flex-direction: column-reverse;
		animation: notify 0.16s var(--ease);
	}
	@keyframes notify {
		from {
			transform: translate(-50%, 6px);
			opacity: 0;
		}
	}
	.summary,
	.expand,
	.symbol,
	.entry,
	.values,
	.dismiss,
	.title {
		display: flex;
		align-items: center;
	}
	.expand {
		flex: 1;
		min-width: 0;
		gap: 10px;
		padding: 8px 11px;
		text-align: start;
	}
	.symbol {
		width: 28px;
		height: 28px;
		justify-content: center;
		flex: none;
		color: #181917;
		background: #ffe900;
	}
	.expand[aria-expanded='true'] > :global(svg) {
		transform: rotate(180deg);
	}
	.dismiss {
		width: 44px;
		min-height: 44px;
		justify-content: center;
		flex: none;
		border-inline-start: 1px solid var(--line);
		align-self: stretch;
	}
	.expand:hover,
	.dismiss:hover {
		background: var(--paper);
	}
	.stack {
		min-width: 0;
		flex: 1;
	}
	.title,
	.entry {
		font-size: 0.875rem;
		line-height: 1.35;
		gap: 6px;
		overflow-wrap: anywhere;
	}
	.title {
		font-weight: 700;
	}
	.entry {
		justify-content: space-between;
	}
	.entry span,
	.title b {
		font: 500 0.74rem var(--mono);
		white-space: nowrap;
		color: var(--blue);
	}
	.values {
		margin-top: 3px;
		flex-wrap: wrap;
		gap: 3px 8px;
		font-size: 0.75rem;
		line-height: 1.35;
		font-variant-numeric: tabular-nums;
		color: var(--muted);
	}
	.values b {
		color: var(--ink);
	}
	ol {
		margin: 0;
		padding: 0;
		overflow: auto;
		max-height: min(35dvh, 230px);
		list-style: none;
		overscroll-behavior: contain;
	}
	li {
		padding: 10px 12px;
		border-bottom: 1px solid var(--line);
	}
	progress {
		display: block;
		height: 4px;
		accent-color: var(--blue);
		width: 100%;
		margin-top: 6px;
	}
	@media (max-width: 600px) {
		.network-scope {
			bottom: auto;
			top: calc(50px + env(safe-area-inset-top));
			flex-direction: column;
		}
		.summary {
			border-bottom: 1px solid var(--line);
		}
		.expand {
			gap: 7px;
			padding: 6px 8px;
		}
	}
	:global([data-network-slot]) > .network-scope {
		position: static;
		transform: none;
		width: 100%;
		flex-direction: column;
		box-shadow: none;
		border: none;
		border-bottom: 1px solid var(--line);
		animation: none;
	}
	:global([data-network-slot]) > .network-scope li {
		border: none;
		border-top: 1px solid var(--line);
	}
	:global([data-network-slot='main']) > .network-scope {
		border-block: 1px solid var(--line);
	}
	:global([data-network-slot='main']) > .network-scope ol {
		max-height: min(19dvh, 156px);
	}
	@media (prefers-reduced-motion: reduce) {
		.network-scope {
			animation: none;
		}
	}
	@media print {
		.network-scope {
			display: none;
		}
	}
</style>
