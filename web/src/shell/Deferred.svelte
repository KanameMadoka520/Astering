<script lang="ts" generics="T">
	import { onDestroy, untrack, type Snippet } from 'svelte'
	import type { Lang } from '../board/types'
	import Modal from '../drive/Modal.svelte'
	let {
		load,
		title,
		lang,
		close,
		standalone = false,
		children,
	}: {
		load: (manual: boolean) => Promise<T>
		title: string
		lang: Lang
		close?: () => void
		standalone?: boolean
		children: Snippet<[T]>
	} = $props()
	let view = $state.raw<Promise<T>>(untrack(() => load(false)))
	let show = $state(false)
	// Cached modules settle before a temporary dialog could steal focus.
	const timer = setTimeout(() => (show = true), 180)
	onDestroy(() => clearTimeout(timer))
	let zh = $derived(lang === 'zh-CN')
</script>

{#snippet status(failed: boolean)}
	{#if failed}
		<p class="issue" role="alert">
			{zh ? '暂时无法加载，请检查网络后重试。' : 'Could not load. Check your connection and try again.'}
		</p>
		<button class="action frame" type="button" onclick={() => (view = load(true))}>
			{zh ? '重新加载' : 'Retry loading'}
		</button>
	{:else}
		<p role="status">{zh ? '正在加载…' : 'Loading…'}</p>
	{/if}
{/snippet}

{#snippet notice(failed: boolean)}
	{#if close}
		<Modal {title} {lang} {close} kicker="ASTERING">
			{@render status(failed)}
		</Modal>
	{:else}
		<div class={{ stage: standalone }} aria-label={title} role="group">{@render status(failed)}</div>
	{/if}
{/snippet}

{#await view}
	{#if show || standalone}{@render notice(false)}{/if}
{:then component}
	{@render children(component)}
{:catch}
	{@render notice(true)}
{/await}
