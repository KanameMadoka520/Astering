<script lang="ts">
	import { ShieldCheck, ArrowUpRight } from '@lucide/svelte'
	import type { Navigation } from '../core/navigation.svelte'
	import type { RunResult } from '@sdk/types.gen'
	import { receipts } from '../versions/receipts'
	let { nav, run, zh }: { nav: Navigation; run: RunResult; zh: boolean } = $props()
	let rows = $derived(receipts(run))
	function go(e: MouseEvent & { currentTarget: HTMLAnchorElement }) {
		if (e.ctrlKey || e.metaKey || e.altKey || e.shiftKey || e.button !== 0) return
		e.preventDefault()
		nav.go(e.currentTarget.href)
	}
	const url = (project: number, id: number) => '/projects/' + project + '/versions?version=' + id
</script>

{#each rows as row}
	<div class="version-receipt">
		<strong>
			<ShieldCheck size={16} />{row.before
				? zh
					? '项目已恢复并核验'
					: 'Project restored and verified'
				: zh
					? '项目版本已保存'
					: 'Project snapshot saved'}
		</strong>
		<a href={url(row.project, row.version)} onclick={go}>{row.name}<ArrowUpRight size={14} /></a>
		{#if row.before && row.tasks}
			<span>
				{row.tasks.active.size}
				{zh ? '项当前任务' : 'active tasks'} · {row.tasks.removed.size}
				{zh ? '项移出' : 'removed'}
			</span>
			<a href={url(row.project, row.before)} onclick={go}>
				{zh ? '核对恢复前保存点' : 'Review pre-restore snapshot'}<ArrowUpRight size={14} />
			</a>
		{/if}
	</div>
{/each}

<style>
	.version-receipt {
		padding: 10px 12px;
		border-left: 3px solid var(--blue);
		background: var(--paper);
		font-size: 0.84rem;
		line-height: 1.55;
		display: flex;
		align-items: center;
		gap: 6px 12px;
		flex-wrap: wrap;
		margin-block: 10px;
	}
	.version-receipt strong,
	.version-receipt a {
		display: inline-flex;
		align-items: center;
		gap: 5px;
		max-width: 100%;
		overflow-wrap: anywhere;
	}
	a {
		color: var(--blue);
	}
	.version-receipt :global(svg) {
		flex: none;
	}
</style>
