<script lang="ts">
	import { toolCaption } from './approval'
	import { grantRecord } from './delegation'
	import ReportButton from './ReportButton.svelte'
	import { cache, created, measured, tokenCount } from './report'
	import type { RunResult, ChatTurn } from '@sdk/types.gen'
	import { safeLink, seconds } from './format'
	let {
		run,
		zh,
		status,
		attachments,
	}: { run: RunResult; zh: boolean; attachments?: ChatTurn['attachments']; status?: ChatTurn['status'] } =
		$props()
	let usage = $derived(run.usage)
	const cached = $derived(measured(run.steps))
	let budget = $derived(run.context_status)
	const latest = $derived(run.steps?.at(-1))
	const latestRound = $derived(latest?.round || run.steps?.length || 0)
	const activeRound = $derived(run.budget?.rounds ?? 0)
	const waiting = $derived(status === 'running' && run.stage === 'model' && activeRound > latestRound)
	const capacity = $derived(budget?.context_window || 0)
	const formatter = $derived(new Intl.NumberFormat(zh ? 'zh-CN' : 'en'))
	const count = (value?: number | null) => (value == null ? '—' : formatter.format(value))
	const roundLabel = (round: number) => (zh ? `第 ${round} 轮` : `Round ${round}`)
	let links = $derived.by(() => {
		const seen = new Set<string>()
		return (run.actions ?? []).flatMap((action) =>
			(action.search?.sources ?? []).flatMap((source) => {
				const url = safeLink(source.url)
				if (!url || seen.has(url.href)) return []
				seen.add(url.href)
				return [{ ...source, url }]
			}),
		)
	})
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
			{#each links as item (item.url.href)}
				<li>
					<a href={item.url.href} target="_blank" rel="noopener noreferrer">
						{item.title || item.url.hostname}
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
		{const grant = $derived(grantRecord(run))}
		<p data-child-receipt>
			{#if grant}
				{zh ? '本轮子代理只读授权' : 'Read-only access this turn'} · MCP × {grant.mcp_server_ids.length} · {zh
					? '图片'
					: 'Images'} × {grant.image_ids.length}
				{#if grant.mcp_server_ids.length}
					<small>MCP · {grant.labels.join(', ')}</small>
				{/if}
				{#if grant.image_ids.length}
					<small>
						{zh ? '图片' : 'Images'} · {grant.image_ids
							.map((id) =>
								[attachments?.find((a) => a.id === id)?.name, id.slice(0, 8)].filter(Boolean).join(' · '),
							)
							.join(', ')}
					</small>
				{/if}
			{:else}
				{zh
					? '旧记录未单独列出子代理权限。继续旧任务时不自动授权外接工具或图片。'
					: 'No separate child grants recorded for this turn. Resuming old work does not grant MCP or image access.'}
			{/if}
		</p>
		{#each run.subagents as item}
			<details>
				<summary>{progress(item.status)} · {item.goal}</summary>
				<small>
					{item.model} · {seconds(item.duration_ms)} · {item.actions?.length ?? 0}
					{zh ? '次工具调用' : 'tool calls'}
				</small>
				{#if item.usage?.reported}<small>
						{zh ? '输入 / 输出' : 'Input / output'}
						{count(tokenCount(item.usage, 'input'))} / {count(tokenCount(item.usage, 'output'))}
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
							{toolCaption(call.tool, zh)} · {call.success ? (zh ? '完成' : 'Completed') : zh ? '失败' : 'Failed'}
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
						{step.progress.batch ?? '—'} / {step.progress.batches ?? '—'}
					</small>{/if}
				<small>
					{zh ? '上下文估计' : 'Estimated context'} · {step.before_tokens || '—'} → {step.after_tokens || '—'} tokens
				</small>
				{#if step.attachment_count}<small>
						{zh ? '关联图片' : 'Images referenced'} · {step.attachment_count}
					</small>{/if}
				{#if step.usage?.reported}<small>
						{zh ? '本次压缩输入 / 输出' : 'Summary input / output'} · {count(tokenCount(step.usage, 'input'))} /
						{count(tokenCount(step.usage, 'output'))}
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
		{#if waiting}
			<section class="usage-scope" data-scope="inflight">
				<h4>{zh ? '请求进行中' : 'Request in progress'} · {roundLabel(activeRound)}</h4>
				<small>{zh ? '等待服务商报告用量' : 'Waiting for usage from the provider'}</small>
			</section>
		{/if}
		{#if latest}
			<section class="usage-scope" data-scope="request">
				<h4>{zh ? '最近完成的模型请求' : 'Latest completed model request'} · {roundLabel(latestRound)}</h4>
				<small>
					{zh ? '输入 / 输出' : 'Input / output'} · {count(tokenCount(latest.usage, 'input'))} /
					{count(tokenCount(latest.usage, 'output'))}
					{#if latest.duration_ms != null}· {seconds(latest.duration_ms)}{/if}
				</small>
				{#if latest.usage?.cache_reported}
					<small>{zh ? '缓存命中' : 'Cached input'} · {count(latest.usage.cached)}</small>
				{/if}
			</section>
		{/if}
		{#if budget}
			<section class="usage-scope" data-scope="context">
				<h4>{zh ? '当前上下文' : 'Current context'}</h4>
				<small>
					{budget.estimated ? '≈' : ''}{count(budget.tokens)}{#if capacity > 0}
						/ {count(capacity)}{/if}
					tokens
					{#if capacity > 0 && budget.tokens != null}· {((budget.tokens / capacity) * 100).toFixed(1)}%{/if}
				</small>
				{#if budget.threshold_tokens}
					<small>{zh ? '自动压缩阈值' : 'Auto-compact at'} · {count(budget.threshold_tokens)} tokens</small>
				{/if}
			</section>
		{/if}
		<section class="usage-scope" data-scope="turn">
			<h4>{zh ? '本轮累计' : 'Turn total'}</h4>
			<dl>
				<div>
					<dt>{zh ? '已完成的模型请求' : 'Completed model requests'}</dt>
					<dd>{count(run.steps?.length ?? 0)}</dd>
				</div>
				<div>
					<dt>{zh ? '累计输入 / 输出' : 'Total input / output'}</dt>
					<dd>
						{count(tokenCount(usage, 'input'))} / {count(tokenCount(usage, 'output'))}
					</dd>
				</div>
				<div>
					<dt>{zh ? '首字' : 'First text'}</dt>
					<dd>{seconds(run.first_text_ms)}</dd>
				</div>
				<div>
					<dt>{zh ? '缓存命中' : 'Cached input'}</dt>
					<dd>
						{count(cached?.read)}{#if cached?.input !== undefined}
							{' / ' + count(cached.input)}{/if}{#if cached?.rate !== undefined}
							{' · ' + cached.rate + '%'}{/if}
					</dd>
				</div>
				<div>
					<dt>{zh ? '模型缓存写入' : 'Model cache writes'}</dt>
					<dd>{count(cached?.written)}</dd>
				</div>
				<div>
					<dt>{zh ? '未命中输入' : 'Uncached input'}</dt>
					<dd>{count(cached?.uncached)}</dd>
				</div>
				<div>
					<dt>{zh ? '推理用量' : 'Reasoning'}</dt>
					<dd>{count(usage?.reasoning_reported ? usage.reasoning : null)}</dd>
				</div>
			</dl>
			{#if cached}<small>
					{zh ? '仅计有缓存数据的主模型请求' : 'Main model requests with cache data only'} · {zh
						? '读取'
						: 'Reads'}
					{cached.reads}/{cached.total} · {zh ? '写入' : 'Writes'}
					{cached.writes}/{cached.total}
				</small>{/if}
			{#if usage?.partial}<small>
					{zh ? '服务商只报告了部分用量。' : 'The provider reported partial usage.'}
				</small>{/if}
		</section>
		<ReportButton {zh} snapshot={{ run, status }} />
		{#if run.system_prompt}
			<details data-run-prompt>
				<summary>{zh ? '本次请求的系统提示词' : 'System prompt for this run'}</summary>
				<small>
					{zh
						? '仅供本人查阅，未包含在诊断报告中。'
						: 'For your own review. Excluded from the diagnostic report.'}
				</small>
				<pre>{run.system_prompt}</pre>
			</details>
		{/if}
		{#each run.steps ?? [] as step, i}
			<details>
				<summary>{step.round ?? i + 1} · {step.model || run.model} · {seconds(step.duration_ms)}</summary>
				{#if step.text}<p>{step.text}</p>{/if}
				{#if step.http_status}<small>HTTP {step.http_status}</small>{/if}
				{#if step.usage?.reported}
					{const hit = $derived(cache(step.usage))}
					<small>
						{zh ? '输入 / 输出' : 'Input / output'} · {count(tokenCount(step.usage, 'input'))} /
						{count(tokenCount(step.usage, 'output'))}
						{#if created(step.usage) !== undefined}
							· {zh ? '缓存写入' : 'Cache writes'} {created(step.usage)}{/if}
						{#if hit}
							· {zh ? '命中率' : 'Cache hit rate'}
							{hit.percentage}% · {zh ? '未命中输入' : 'Uncached input'}
							{hit.uncached}{/if}
					</small>
				{/if}
				{#if !step.usage?.cache_reported}
					<small>{zh ? '服务商未提供缓存命中数。' : 'Cache hits not reported by the provider.'}</small>
				{/if}
				{#if step.tool_schema_bytes}
					<small>
						{zh ? '工具定义' : 'Tool schema'} · {step.tool_schema_bytes} B
						{#if step.catalog_schema_bytes}
							· {zh ? '全部可用定义' : 'Available schemas'} {step.catalog_schema_bytes} B{/if}
					</small>
				{/if}
				{#if step.loaded_tools?.length}<small>
						{zh ? '本轮可用工具' : 'Available tools'} · {step.loaded_tools.join(' / ')}
					</small>{/if}
				{#if step.stop_reason}<p>{step.stop_reason}</p>{/if}
			</details>
		{/each}
		{#each run.operations ?? [] as op}
			<p>{op.external ? op.tool : toolCaption(op.tool, zh)} · {op.status}{op.error_code ? ' · ' + op.error_code : ''}</p>
		{/each}
		{#each run.actions ?? [] as call}
			<details>
				<summary>
					{toolCaption(call.tool, zh)} · {call.success ? (zh ? '完成' : 'Completed') : zh ? '失败' : 'Failed'} · {seconds(
						call.duration_ms,
					)}
				</summary>
				{#if call.result}<pre>{call.result}</pre>{/if}
			</details>
		{/each}
		{#if run.trace_id}<small>{zh ? '追踪编号' : 'Trace'} · {run.trace_id}</small>{/if}
	{/if}
</details>

<style>
	.usage-scope {
		padding: 8px 0;
		border-top: 1px solid var(--ar-grey);
	}
	.usage-scope h4 {
		margin: 0 0 3px;
		font-size: 0.82rem;
		font-weight: 600;
	}
	.usage-scope small {
		display: block;
	}
	[data-child-receipt] {
		overflow-wrap: anywhere;
		white-space: normal;
	}
</style>
