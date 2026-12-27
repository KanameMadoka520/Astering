<script lang="ts">
	import type { Lang } from '../board/types'
	import { Check } from '@lucide/svelte'
	import Modal from './Modal.svelte'
	import Pager from './Pager.svelte'
	let {
		lang,
		values,
		current,
		pick,
		close,
	}: {
		lang: Lang
		values: string[]
		current: string
		pick: (value: string) => void
		close: () => void
	} = $props()
	let zh = $derived(lang === 'zh-CN')
	let q = $state('')
	let list = $state<HTMLElement>()
	let matches = $derived.by(() => {
		const term = q.trim().toLowerCase()
		return term ? values.filter((value) => value.toLowerCase().includes(term)) : values
	})
	const block = 40
	let pages = $derived(Math.max(1, Math.ceil(matches.length / block)))
	let page = $state(1)
	let cursor = $derived(Math.min(page, pages))
	let visible = $derived(matches.slice((cursor - 1) * block, cursor * block))
	function go(n: number) {
		page = n
		if (list) list.scrollTop = 0
	}
</script>

<Modal {lang} {close} title={zh ? '选择分类' : 'Choose category'} kicker={'INDEX / ' + values.length}>
	<div class="filter">
		<input
			type="search"
			aria-label={zh ? '查找分类' : 'Find a category'}
			placeholder={zh ? '查找分类' : 'Find a category'}
			bind:value={q}
			oninput={() => go(1)}
			onkeydown={(e) => {
				if (e.key === 'Enter' && !e.isComposing) {
					e.preventDefault()
					if (matches.length === 1) pick(matches[0])
				}
			}}
		/>
		<button type="button" class="action frame" onclick={() => pick('')}>
			{zh ? '全部分类' : 'All categories'}
		</button>
	</div>
	<div class="categories" bind:this={list}>
		{#each visible as value (value)}
			<button type="button" aria-pressed={value === current} onclick={() => pick(value)}>
				<bdi>{value}</bdi>{#if value === current}<Check size={16} />{/if}
			</button>
		{:else}
			<p role="status">{zh ? '没有匹配的分类' : 'No matching categories'}</p>
		{/each}
	</div>
	{#snippet footer()}
		<span class="digits" aria-live="polite">{matches.length} {zh ? '项' : 'matches'}</span>
		{#if pages > 1}<Pager {zh} page={cursor} {pages} {go} />{/if}
	{/snippet}
</Modal>

<style>
	.filter {
		display: flex;
		gap: 8px;
		align-items: center;
	}
	.filter input {
		flex: 1;
		min-width: 0;
	}
	.categories {
		overflow: auto;
		overscroll-behavior: contain;
		max-height: min(46dvh, 26rem);
		margin-block: 10px 0;
	}
	.categories button {
		width: 100%;
		display: flex;
		gap: 8px;
		align-items: center;
		text-align: start;
		padding: 9px;
		min-height: 44px;
		border-bottom: 1px solid var(--line);
		font-size: 0.92rem;
	}
	.categories bdi {
		flex: 1;
		overflow-wrap: anywhere;
	}
	.categories button:is(:hover, :focus-visible, [aria-pressed='true']) {
		background: var(--paper);
		color: var(--blue);
	}
</style>
