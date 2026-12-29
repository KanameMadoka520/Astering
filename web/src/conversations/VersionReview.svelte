<script lang="ts">
	import { Eye, ArchiveRestore } from '@lucide/svelte'
	import type { Operation } from '@sdk/types.gen'
	import type { Session } from '../core/session'
	import { openView } from '../core/viewLoader'
	import Deferred from '../shell/Deferred.svelte'
	import { showSeparateTabLink } from '../shell/separateTab'
	import { proposal } from '../versions/receipts'
	let { session, operation, zh, dirty }: { session: Session; operation: Operation; zh: boolean; dirty: boolean } = $props()
	let item = $derived(proposal(operation))
	const separateTab = showSeparateTabLink()
	let expanded = $state(false)
</script>

<section class="version-proposal">
	<strong>
		<ArchiveRestore size={18} />{operation.tool === 'restore_project_version'
			? zh
				? '准备恢复项目'
				: 'Restore project'
			: zh
				? '准备保存版本'
				: 'Save snapshot'}
	</strong>
	{#if dirty}
		<p role="status">
			{zh ? '参数已编辑，请更新预览，再核对本次影响。' : 'Update the preview to review your edited proposal.'}
		</p>
	{:else if item}
		<p>{item.title} · #{item.project}</p>
		<b>{item.sequence ? '№ ' + item.sequence + ' · ' : ''}{item.name || '#' + item.version}</b>
		{#if item.version}
			<p>
				{zh
					? '恢复会替换当前项目、任务、附件和看板布局。恢复前后会各保存一个版本。'
					: 'This replaces project content, tasks, attachments and board layout. Snapshots will be saved before and after the restore.'}
			</p>
			{#if item.effects && item.preserved}
				{const [added, updated, removed] = $derived(item.effects)}
				{const [comments, checkins, progress, entries] = $derived(item.preserved)}
				<p>
					{zh
						? `任务将新增 ${added}、修改 ${updated}、移出 ${removed}。`
						: `Tasks to add ${added}, update ${updated}, remove ${removed}.`}
				</p>
				<p>
					{zh
						? `保留当前权限及 ${comments} 条评论、${checkins} 次打卡、${progress} 条进度记录和 ${entries} 条工时记录。`
						: `Current access, ${comments} comments, ${checkins} check-ins, ${progress} progress entries and ${entries} time records stay intact.`}
				</p>
			{:else}
				<p role="alert">
					{zh ? '影响范围不完整，请先查看恢复预览。' : 'Impact summary incomplete. Check the preview first.'}
				</p>
			{/if}
			{#if separateTab}
				<a
					target="_blank"
					rel="noopener noreferrer"
					href={'/projects/' + item.project + '/versions?version=' + item.version}
				>
					<Eye size={16} />{zh ? '在新标签页核对差异' : 'Review full preview in a new tab'}
				</a>
			{:else}
				<button class="action preview" aria-expanded={expanded} onclick={() => (expanded = !expanded)}>
					<Eye size={16} />{zh ? '核对完整差异' : 'Review full preview'}
				</button>
				{#if expanded}
					<Deferred
						title={zh ? '完整差异' : 'Full preview'}
						lang={zh ? 'zh-CN' : 'en'}
						load={(manual) => openView('versions/InlineDiff', () => import('../versions/InlineDiff.svelte'), manual)}
					>
						{#snippet children(module)}
							<module.default
								{session}
								lang={zh ? 'zh-CN' : 'en'}
								path={{ project: item!.project, version: item!.version! }}
							/>
						{/snippet}
					</Deferred>
				{/if}
			{/if}
		{:else}
			<p>
				{zh
					? '保存当前项目快照，项目内容保持不变。'
					: 'Captures the current project without changing its content.'}
			</p>
		{/if}
	{:else}
		<p role="alert">
			{zh
				? '无法核实项目和版本，请先拒绝并重新获取预览。'
				: 'Project or snapshot not verified. Reject and request a new preview.'}
		</p>
	{/if}
</section>

<style>
	.version-proposal {
		font-size: 0.87rem;
		line-height: 1.55;
		background: var(--paper);
		border: 1px solid var(--line);
		border-left: 4px solid var(--accent);
		padding: 12px;
		overflow-wrap: anywhere;
	}
	p {
		margin-block: 5px;
	}
	strong,
	.preview,
	a {
		display: inline-flex;
		align-items: center;
		gap: 6px;
		max-width: 100%;
	}
	a {
		color: var(--blue);
	}
	.version-proposal :global(svg) {
		flex: none;
	}
</style>
