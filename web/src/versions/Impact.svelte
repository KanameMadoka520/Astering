<script lang="ts">
	import { ShieldCheck } from '@lucide/svelte'
	import { entityName, faultText } from './labels'
	import type { Plan } from './model'
	let { zh, plan }: { zh: boolean; plan: Plan } = $props()
	let rows = $derived(
		(['task', 'view', 'bucket', 'attachment'] as const).map((key) => ({
			key,
			label: entityName(key, zh),
			a: plan.summary[`added_${key}s`] ?? 0,
			u: plan.summary[`updated_${key}s`] ?? 0,
			r: plan.summary[`removed_${key}s`] ?? 0,
		})),
	)
	let active = $derived(rows.filter((r) => r.a + r.u + r.r > 0))
	let facts = $derived(plan.preserved)
</script>

<section class="impact">
	{#if plan.conflicts?.length}
		<div class="conflicts" role="alert">
			<strong>{zh ? '暂时无法恢复，请先处理以下冲突' : 'Resolve these conflicts before restoring'}</strong>
			<ul>
				{#each plan.conflicts as item}
					<li>
						{#if item.kind}{entityName(item.kind, zh)}
						{/if}{#if item.entity_id}#{item.entity_id} ·
						{/if}{faultText(item.code, zh) ??
							(zh ? '请检查相关内容和权限后重试。' : 'Check related content and access.')}
					</li>
				{/each}
			</ul>
		</div>
	{/if}
	{#if active.length}
		<table>
			<thead>
				<tr>
					<th>{zh ? '内容' : 'Content'}</th><th>{zh ? '将恢复' : 'Restore'}</th><th>
						{zh ? '将更新' : 'Update'}
					</th><th>{zh ? '将移除' : 'Remove'}</th>
				</tr>
			</thead>
			<tbody>
				{#each active as row (row.key)}
					<tr>
						<th>{row.label}</th><td class={{ add: row.a > 0 }}>{row.a ? '+' + row.a : '—'}</td><td
							class={{ edit: row.u > 0 }}
						>
							{row.u || '—'}
						</td><td class={{ cut: row.r > 0 }}>{row.r ? '−' + row.r : '—'}</td>
					</tr>
				{/each}
			</tbody>
		</table>
	{/if}
	{#if plan.summary.project_changed}<p class="hint">
			{zh ? '项目资料或公告会发生变化。' : 'Project details or announcements will change.'}
		</p>{/if}
	<div class="facts">
		<strong><ShieldCheck size={16} />{zh ? '将保留' : 'Kept'}</strong>
		<span>{zh ? '当前权限' : 'Current permissions'}</span>
		<span>{facts.comments} {zh ? '条评论' : 'comments'}</span>
		<span>{facts.checkins} {zh ? '次打卡' : 'check-ins'}</span>
		<span>{facts.progress} {zh ? '条进度记录' : 'progress logs'}</span>
		<span>{facts.time_entries} {zh ? '条计时记录' : 'time entries'}</span>
		{#if facts.comment_attachments}<span>
				{facts.comment_attachments}
				{zh ? '个评论附件' : 'comment attachments'}
			</span>{/if}
	</div>
</section>

<style>
	.impact {
		font-size: 0.84rem;
		line-height: 1.55;
		display: grid;
		grid-template-columns: minmax(0, 1fr);
		gap: 10px;
		margin-block: 12px;
	}
	.conflicts {
		border-inline-start: 3px solid var(--error);
		background: color-mix(in srgb, var(--error) 5%, var(--surface));
		padding: 10px 12px;
		overflow-wrap: anywhere;
		max-height: 230px;
		overflow: auto;
	}
	.conflicts ul {
		padding-inline-start: 1.4em;
		margin-bottom: 0;
	}
	.facts,
	.facts strong {
		display: flex;
		align-items: center;
		gap: 4px 10px;
		flex-wrap: wrap;
	}
	.facts {
		background: var(--paper);
		padding: 10px;
	}
	.facts span {
		display: inline;
	}
	th,
	td {
		font-variant-numeric: tabular-nums;
		padding: 6px;
		border-bottom: 1px solid var(--line);
		overflow-wrap: anywhere;
	}
	th {
		font-weight: 550;
	}
	table {
		width: 100%;
		border-collapse: collapse;
		table-layout: fixed;
		text-align: end;
	}
	thead {
		color: var(--muted);
	}
	tr th:first-child {
		text-align: start;
	}
	.add,
	.edit,
	.cut {
		font-weight: 650;
	}
	.add {
		background: color-mix(in srgb, var(--accent) 15%, var(--surface));
	}
	.edit {
		color: var(--blue);
	}
	.cut {
		color: var(--error);
	}
</style>
