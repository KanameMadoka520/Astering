<script lang="ts">
	import type { Compaction, ChatTurn } from '@sdk/types.gen'
	import { stamp } from './format'
	import { evidence } from './compacted'
	let {
		entry,
		turns,
		zh,
		locate,
	}: { entry: Compaction; turns?: ChatTurn[] | null; zh: boolean; locate: (index: number) => void } = $props()
	let open = $state(false)
	let source = $derived(open ? evidence(turns, entry.through) : undefined)
</script>

<details data-compaction bind:open>
	<summary>{zh ? '上下文摘要' : 'Context summary'} · {stamp(entry.created)}</summary>
	{#if open}
		{#if source}
			<section data-compaction-outcome>
				<strong>
					{zh ? '原始执行记录' : 'Original receipts'} · {zh
						? '前 ' + entry.through + ' 轮'
						: 'Through turn ' + entry.through}
				</strong>
				<div>
					<span>{zh ? '操作成功' : 'Succeeded'} {source.succeeded}</span>
					<span>{zh ? '操作失败' : 'Failed'} {source.failed}</span>
					<span>{zh ? '已拒绝' : 'Rejected'} {source.rejected}</span>
					<span>{zh ? '结果未知' : 'Uncertain'} {source.uncertain}</span>
				</div>
				{#if source.latest}
					{#if source.failedCalls || source.unfinishedChildren}
						<small>
							{zh ? '失败的工具调用' : 'Failed tool calls'}
							{source.failedCalls} · {zh ? '未完成的调查' : 'Incomplete investigations'}
							{source.unfinishedChildren}
						</small>
					{/if}
					<small>
						{zh ? '未完成回合' : 'Incomplete turns'}
						{source.incomplete} · {zh ? '未采纳的补充' : 'Unapplied instructions'}
						{source.pending}
					</small>
					<small>
						{zh
							? '有事项需要核对。中断前的更改可能已生效，请先查看原记录。'
							: 'Check the original before retrying. Changes before an interruption may have taken effect.'}
					</small>
					<button class="action" onclick={() => locate(source!.latest - 1)}>
						{zh ? '核对第 ' + source.latest + ' 轮' : 'Check turn ' + source.latest} ↗
					</button>
				{/if}
			</section>
		{:else}
			<small>
				{zh
					? '此摘要缺少可核对的完整记录，请查阅原对话。'
					: 'Incomplete source history. Check the original conversation.'}
			</small>
		{/if}
		<small>
			{zh ? '模型摘要 · 以执行记录为准' : 'AI summary · Use receipts to confirm changes'}{#if entry.model}
				· {entry.model}{/if}
		</small>
		<p>{entry.summary}</p>
	{/if}
</details>

<style>
	details {
		font-size: 0.875rem;
		overflow-wrap: anywhere;
		line-height: 1.55;
	}
	summary {
		padding-block: 10px;
		cursor: pointer;
	}
	section {
		margin-block: 2px 12px;
		padding: 10px 12px;
		border-inline-start: 3px solid currentColor;
		background: var(--ar-glow);
	}
	div {
		display: flex;
		flex-wrap: wrap;
		gap: 2px 12px;
		font-variant-numeric: tabular-nums;
	}
	small {
		display: block;
		color: var(--muted);
		font-size: 0.8125rem;
		margin-block-start: 4px;
	}
	button {
		margin-block-start: 8px;
		min-height: 44px;
	}
	p {
		white-space: pre-wrap;
		margin: 0;
	}
</style>
