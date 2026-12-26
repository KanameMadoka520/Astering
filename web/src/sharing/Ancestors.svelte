<script lang="ts">
	import type { Project } from '@sdk/types.gen'
	import { ArrowUpRight } from '@lucide/svelte'
	import { role, label, display, type Source, type Tab, type Context } from './model'
	import Pager from './Pager.svelte'
	let {
		zh,
		source,
		current,
		tab,
		nav,
		retry,
	}: { zh: boolean; source: Source; current: Project; tab: Tab; nav: Context['nav']; retry: () => void } =
		$props()
	let page = $state(1)
	let open = $state(false)
	let parent = $derived(source.project)
	let extra = $derived(
		tab === 'user' && parent.owner && current.owner?.id !== parent.owner.id ? parent.owner : null,
	)
</script>

<details class="sharing-panel" bind:open>
	<summary>
		<strong class="row-name">{parent.title}</strong> · {source.failed
			? zh
				? '未加载'
				: 'Unavailable'
			: source.entries.length + (extra ? 1 : 0)}
	</summary>
	{#if open}
		{#if source.failed}<button class="action frame" onclick={retry}>{zh ? '重试加载' : 'Retry'}</button>
		{:else}
			{#if extra && page === 1}
				<div class="sharing-record">
					<div class="sharing-person">
						<strong class="row-name">{display(extra)}</strong><small>
							{zh ? '上级项目所有者' : 'Parent owner'}
						</small>
					</div>
					<span class="role admin">{role(2, zh)}</span>
				</div>
			{/if}
			{#each source.entries.slice((page - 1) * 30, page * 30) as grant (grant.item.id)}
				<div class="sharing-record">
					<strong class="row-name">{label(grant, zh)}</strong><span class="role">
						{role(grant.item.permission, zh)}
					</span>
				</div>
			{/each}
			<Pager {zh} {page} pages={Math.ceil(source.entries.length / 30)} change={(n) => (page = n)} />
			{#if parent.max_permission === 2 && !parent.is_archived}
				<button class="action" onclick={() => nav.go('/projects/' + parent.id + '/settings/share')}>
					{zh ? '在上级项目中管理' : 'Manage on parent project'}<ArrowUpRight size={15} />
				</button>
			{/if}
		{/if}
	{/if}
</details>

<style>
	details {
		padding: 0 15px;
		margin-top: 12px;
	}
	details[open] {
		padding-bottom: 10px;
	}
	summary {
		cursor: pointer;
		padding: 14px 0;
		overflow-wrap: anywhere;
	}
</style>
