<script lang="ts">
	import type { RunResult } from '@sdk/types.gen'
	import { safeLink, seconds } from './format'
	let { run, zh }: { run: RunResult; zh: boolean } = $props()
	let usage = $derived(run.usage)
	let budget = $derived(run.context_status)
	let links = $derived(
		run.actions
			?.flatMap((a) => a.search?.sources ?? [])
			.map((source) => ({ ...source, url: safeLink(source.url) }))
			.filter((s) => s.url) ?? [],
	)
	let expanded = $state(false)
	function progress(status?: string) {
		if (status === 'completed') return zh ? '已完成' : 'Completed'
		if (status === 'stopped') return zh ? '已停止' : 'Stopped'
		if (status === 'failed') return zh ? '未完成' : 'Incomplete'
		return zh ? '调查中' : 'Working'
	}
</script>

{#if links.length}
	<details class="ar-sources">
		<summary>{zh ? '参考资料' : 'Sources'} · {links.length}</summary>
		<ol>
			{#each links as item}
				<li>
					<a href={item.url!.href} target="_blank" rel="noopener noreferrer">
						{item.title || item.url!.hostname}
					</a>
					{#if item.snippet}<small>{item.snippet}</small>{/if}
				</li>
			{/each}
		</ol>
	</details>
{/if}
{#if run.subagents?.length}
	<details class="ar-sources ar-group" data-group>
		<summary>
			{zh ? '并行调查' : 'Parallel investigations'} · {run.subagents.filter((s) => s.status === 'completed')
				.length} / {run.subagents.length}
		</summary>
		{#each run.subagents as item}
			<details>
				<summary>{progress(item.status)} · {item.goal}</summary>
				<small>
					{item.model} · {seconds(item.duration_ms)} · {item.actions?.length ?? 0}
					{zh ? '次工具调用' : 'tool calls'}
				</small>
				{#if item.usage?.reported}<small>
						{zh ? '输入 / 输出' : 'Input / output'}
						{item.usage.input ?? 0} / {item.usage.output ?? 0}
					</small>{/if}
				{#if item.reply}<p>{item.reply}</p>{/if}
				{#if item.error}<p>
						{item.error === 'PARTIAL'
							? zh
								? '达到子任务上限，需要进一步核实。'
								: 'Child limit reached. Further verification needed.'
							: item.error}
					</p>{/if}
				{#each item.actions ?? [] as call}
					<details>
						<summary>
							{call.tool} · {call.success ? (zh ? '完成' : 'Completed') : zh ? '失败' : 'Failed'}
						</summary>
						<pre>{call.result ?? '—'}</pre>
					</details>
				{/each}
			</details>
		{/each}
	</details>
{/if}
{#if run.auto_compactions?.length}
	<details class="ar-sources ar-group" data-checkpoint>
		<summary>
			{zh ? '自动压缩' : 'Context summaries'} · {run.auto_compactions.filter((s) => s.status === 'completed')
				.length} / {run.auto_compactions.length}
		</summary>
		{#each run.auto_compactions as step}
			<details>
				<summary>
					{step.status === 'running' ? (zh ? '正在整理' : 'Summarizing') : progress(step.status)} · {seconds(
						step.duration_ms,
					)}
				</summary>
				{#if step.progress}<small>
						{zh ? '分批处理' : 'Batch'}
						{step.progress.batch ?? 1} / {step.progress.batches ?? 1}
					</small>{/if}
				<small>
					{zh ? '上下文估计' : 'Estimated context'} · {step.before_tokens ?? '—'} → {step.after_tokens || '—'} tokens
				</small>
				{#if step.attachment_count}<small>
						{zh ? '关联图片' : 'Images referenced'} · {step.attachment_count}
					</small>{/if}
				{#if step.usage?.reported}<small>
						{zh ? '本次压缩输入 / 输出' : 'Summary input / output'} · {step.usage.input ?? 0} / {step.usage
							.output ?? 0}
					</small>{/if}
				{#if step.summary}<p>{step.summary}</p>{/if}
				{#if step.error}<small>
						{zh ? '原记录保留，本次摘要未应用。' : 'History was preserved. This summary was not applied.'}
						{step.error}
					</small>{/if}
			</details>
		{/each}
	</details>
{/if}
<details class="ar-execution" bind:open={expanded}>
	<summary>
		{zh ? '执行记录' : 'Execution log'}{#if run.steps?.length}
			· {run.steps.length}
			{zh ? '轮' : run.steps.length === 1 ? 'round' : 'rounds'}{/if}{#if run.actions?.length}
			· {run.actions.length} {zh ? '次工具调用' : run.actions.length === 1 ? 'tool call' : 'tool calls'}{/if}
	</summary>
	{#if expanded}
		<dl>
			<div>
				<dt>{zh ? '首字' : 'First text'}</dt>
				<dd>{seconds(run.first_text_ms)}</dd>
			</div>
			<div>
				<dt>{zh ? '累计输入 / 输出' : 'Total input / output'}</dt>
				<dd>{usage?.reported ? (usage.input ?? '—') + ' / ' + (usage.output ?? '—') : '—'}</dd>
			</div>
			<div>
				<dt>{zh ? '缓存命中' : 'Cached input'}</dt>
				<dd>{usage?.cache_reported ? (usage.cached ?? '—') : '—'}</dd>
			</div>
			<div>
				<dt>{zh ? '推理用量' : 'Reasoning'}</dt>
				<dd>{usage?.reasoning_reported ? (usage.reasoning ?? '—') : '—'}</dd>
			</div>
		</dl>
		{#if budget}
			<small>
				{zh ? '当前上下文' : 'Current context'} · {budget.estimated ? '≈' : ''}{budget.tokens ?? '—'}
				{#if budget.context_window}
					/ {budget.context_window}{/if} tokens
				{#if budget.threshold_tokens}
					· {zh ? '自动压缩阈值' : 'Auto-compact at'} {budget.threshold_tokens}
				{/if}
			</small>
		{/if}
		{#if usage?.partial}<small>
				{zh ? '服务商只报告了部分用量。' : 'The provider reported partial usage.'}
			</small>{/if}
		{#each run.steps ?? [] as step, i}
			<details>
				<summary>{step.round ?? i + 1} · {step.model || run.model} · {seconds(step.duration_ms)}</summary>
				{#if step.text}<p>{step.text}</p>{/if}
				{#if step.loaded_tools?.length}<small>
						{zh ? '本轮可用工具' : 'Available tools'} · {step.loaded_tools.join(' / ')}
					</small>{/if}
				{#if step.stop_reason}<p>{step.stop_reason}</p>{/if}
			</details>
		{/each}
		{#each run.operations ?? [] as op}
			<p>{op.tool} · {op.status}{op.error_code ? ' · ' + op.error_code : ''}</p>
		{/each}
		{#each run.actions ?? [] as call}
			<details>
				<summary>
					{call.tool} · {call.success ? (zh ? '完成' : 'Completed') : zh ? '失败' : 'Failed'} · {seconds(
						call.duration_ms,
					)}
				</summary>
				{#if call.result}<pre>{call.result}</pre>{/if}
			</details>
		{/each}
		{#if run.trace_id}<small>{zh ? '追踪编号' : 'Trace'} · {run.trace_id}</small>{/if}
	{/if}
</details>
