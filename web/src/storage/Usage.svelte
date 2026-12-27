<script lang="ts">
	import type { DriveUsage } from '@sdk/types.gen'
	import { ArrowUpRight, LockKeyhole } from '@lucide/svelte'
	import { locationFor, usageLabels } from '../drive/model'
	import type { Context } from './model'
	let { nav, lang, rows }: Pick<Context, 'nav' | 'lang'> & { rows: DriveUsage[] } = $props()
	let zh = $derived(lang === 'zh-CN')
	function name(row: DriveUsage) {
		const k = row.kind as keyof typeof usageLabels
		return Object.hasOwn(usageLabels, k) ? usageLabels[k][zh ? 0 : 1] : zh ? '其他引用' : 'Reference'
	}
</script>

<ul>
	{#each rows as row}
		<li>
			{#if row.restricted}<LockKeyhole size={13} />{zh ? '受限位置' : 'Restricted location'}
			{:else if locationFor(row)}<button onclick={() => nav.go(locationFor(row)!)}>
					{name(row)} · {row.title || '#'}
					<ArrowUpRight size={14} />
				</button>
			{:else}{name(row)}{row.title ? ' · ' + row.title : ''}
			{/if}
		</li>
	{/each}
</ul>

<style>
	ul {
		padding: 0;
		margin: 6px 0;
		list-style: none;
	}
	li,
	button {
		display: flex;
		align-items: center;
		text-align: left;
		gap: 6px;
		overflow-wrap: anywhere;
		line-height: 1.55;
	}
	button {
		padding: 5px 0;
		color: var(--blue);
		font-size: inherit;
	}
	@media (pointer: coarse), (max-width: 680px) {
		button {
			min-height: 44px;
		}
	}
	button:hover {
		text-decoration: underline;
	}
</style>
