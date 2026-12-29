<script lang="ts">
	import type { Project } from '@sdk/types.gen'
	import type { Session } from '../core/session'
	import type { Lang } from '../board/types'
	import { createQuery } from '@tanstack/svelte-query'
	import {
		ArrowLeft,
		RefreshCw,
		Undo2,
		Trash2,
		ArrowRight,
		ChevronDown,
		BookOpen,
		GitCompareArrows,
	} from '@lucide/svelte'
	import { formatDate, size } from '../drive/model'
	import { zoneFor } from '../history/dates'
	import {
		eligible,
		validEntity,
		kinds,
		type Scope,
		type Intent,
		type Route,
		type Kind,
		type Entity as EntityPath,
	} from './model'
	import { entityName, fieldName, operationName, kindName, snapshotTitle } from './labels'
	import { selected, index, impact, errorText } from './service'
	import Issue from '../shell/Issue.svelte'
	import Pager from '../sharing/Pager.svelte'
	import Impact from './Impact.svelte'
	import Entity from './Entity.svelte'
	import '../drive/controls.css'
	let { session, lang, path, route, change, archive }: {
		session: Session
		lang: Lang
		path: Scope
		route: Pick<Route, 'content' | 'sheet' | 'kind'>
		change: (content: boolean, sheet: number, kind: Kind) => void
		archive?: { project: Project; back: () => void; open: (action: Intent) => void }
	} = $props()
	let project = $derived(archive?.project)
	let zh = $derived(lang === 'zh-CN'),
		zone = $derived(zoneFor(session.user.settings?.timezone))
	let active = $state(''),
		initial = $state('')
	let content = $derived(route.content)
	const record = createQuery(() => selected(session, path))
	const preview = createQuery(() => impact(session, path, route.sheet, !content && record.isSuccess))
	const entities = createQuery(() =>
		index(session, path, route.sheet, route.kind, content && record.isSuccess),
	)
	// A key change remounts this pane immediately, before the query GC timer.
	// A 409 must never pin the previous cached plan as the next approval baseline.
	let detail = $derived(record.isFetchedAfterMount ? record.data : undefined),
		plan = $derived(preview.isSuccess && preview.isFetchedAfterMount ? preview.data : undefined)
	let stale = $derived(!!plan && !!initial && initial !== plan.plan_hash)
	let allowed = $derived(!stale && !preview.isFetching && !!detail && !!project && eligible(project, detail, plan))
	let source = $derived(content ? entities : preview)
	let pages = $derived((content ? entities.data?.total_pages : plan?.changes.total_pages) || 1)
	let rows = $derived(
		(content ? entities.data?.items : plan?.changes.items)?.map((row) => ({
			id: row.kind + '-' + row.entity_id,
			kind: row.kind,
			title: row.title,
			entity: row.entity_id,
			path: validEntity(row.kind, row.entity_id)
				? ({ ...path, kind: row.kind, entity: row.entity_id! } satisfies EntityPath)
				: undefined,
			operation: 'operation' in row ? String(row.operation ?? '') : undefined,
			fields: 'fields' in row && Array.isArray(row.fields) ? (row.fields as string[]) : undefined,
		})) ?? [],
	)
	$effect(() => {
		if (plan && !preview.isFetching && !initial) initial = plan.plan_hash
	})
	function jump(content: boolean, sheet = 1, kind: Kind = '') {
		active = ''
		change(content, sheet, kind)
	}
	async function refresh() {
		active = ''
		initial = ''
		if (content) await entities.refetch()
		else {
			const result = await preview.refetch()
			if (result.data) initial = result.data.plan_hash
		}
	}
</script>

<section class={['version-detail', 'panel', { 'embedded-detail': !archive, 'drive-ui': !archive }]}>
	{#if archive}
		<button class="action mobile-return" onclick={archive.back}>
			<ArrowLeft size={16} />{zh ? '全部保存点' : 'All snapshots'}
		</button>
	{/if}
	{#if record.isError}<Issue {lang} error={record.error} retry={() => record.refetch()} />
	{:else if !detail}<p role="status">{zh ? '正在读取保存点…' : 'Loading snapshot…'}</p>
	{:else}
		<div class="topline">
			<span class="serial digits">#{detail.sequence}</span><strong>{kindName(detail.kind, zh)}</strong>
			<span>{formatDate(detail.created, lang, zone, true)}</span>
			{#if detail.created_by?.username}<span class="row-name">@{detail.created_by.username}</span>{/if}
		</div>
		<h2 class="row-name">{snapshotTitle(detail, zh)}</h2>
		<div class="counts">
			{#each [{ kind: 'task', count: detail.task_count }, { kind: 'view', count: detail.view_count }, { kind: 'bucket', count: detail.bucket_count }, { kind: 'attachment', count: detail.attachment_count }] as metric (metric.kind)}
				<button onclick={() => jump(true, 1, metric.kind as Kind)}>
					<strong class="digits">{metric.count ?? '—'}</strong>
					<span>{entityName(metric.kind, zh)}</span><ArrowRight size={13} />
				</button>
			{/each}
		</div>
		<details class="bytes">
			<summary>
				{zh ? '新增存储' : 'Added storage'} <strong>{size(detail.new_object_bytes)}</strong> · {zh
					? '引用文件'
					: 'Referenced files'} <strong>{size(detail.referenced_file_bytes)}</strong>
			</summary>
			<p class="hint">{zh ? '内容大小' : 'Uncompressed content'} · {size(detail.content_bytes)}</p>
			<p class="hint">
				{zh
					? '新增存储只计算新增的压缩内容，不含数据库开销。文件复用原件，引用大小不等于新增占用。'
					: 'Added storage counts newly compressed objects only and excludes database overhead. Files reuse originals. Referenced bytes are not additional storage.'}
			</p>
		</details>
		<div class="actions">
			<div role="group" aria-label={zh ? '版本内容' : 'Snapshot section'}>
				<button class="action" aria-pressed={!content} onclick={() => jump(false)}>
					<GitCompareArrows size={16} />{zh ? '恢复预览' : 'Preview'}
				</button>
				<button class="action" aria-pressed={content} onclick={() => jump(true)}>
					<BookOpen size={16} />{zh ? '保存的内容' : 'Contents'}
				</button>
			</div>
			<button
				class="icon-key"
				aria-label={zh ? '重新读取版本' : 'Reload snapshot'}
				disabled={source.isFetching}
				onclick={refresh}
			>
				<RefreshCw size={17} />
			</button>
			{#if archive?.project.max_permission === 2}
				<button class="action critical" onclick={() => archive?.open({ mode: 'delete', snapshot: detail! })}>
					<Trash2 size={16} />{zh ? '删除保存点' : 'Delete snapshot'}
				</button>
			{/if}
		</div>
		{#if content}
			<label class="field kind">
				{zh ? '按内容类型筛选' : 'Content type'}
				<select value={route.kind} onchange={(e) => jump(true, 1, e.currentTarget.value as Kind)}>
					{#each kinds as k}
						<option value={k}>{k ? entityName(k, zh) : zh ? '全部内容' : 'All content'}</option>
					{/each}
				</select>
			</label>
		{:else if plan}
			<Impact {zh} {plan} />
			{#if stale}<p class="critical" role="alert">
					{zh
						? '预览期间项目已变化。请点击重新读取版本后核对新的影响。'
						: 'The project changed during preview. Reload to review the current impact.'}
				</p>
			{:else if project?.is_archived}
				{#if !plan.conflicts?.some((conflict) => conflict.code === 'project_version_archived')}
					<p class="notice">{zh ? '恢复前需要先取消归档。' : 'Unarchive this project before restoring.'}</p>
				{/if}
			{:else if !preview.isFetching && plan.changes.total === 0}<p class="notice">
					{zh
						? '当前内容与此保存点一致，无需恢复。'
						: 'Current content matches this snapshot. No restore is needed.'}
				</p>
			{:else if project && project.max_permission !== 2}<p class="hint">
					{zh ? '只有项目管理员可以恢复内容。' : 'Only project admins can restore content.'}
				</p>{/if}
			<div class="apply">
				<strong>{plan.changes.total} {zh ? '项变化' : 'changes'}</strong>
				{#if archive?.project.max_permission === 2}
					<button
						class="action solid"
						disabled={!allowed}
						onclick={() => archive?.open({ mode: 'restore', snapshot: detail!, plan: plan! })}
					>
						<Undo2 size={16} />{zh ? '恢复到此版本' : 'Restore this version'}
					</button>
				{/if}
			</div>
		{/if}
		{#if source.isError}<p class="critical" role="alert">{errorText(source.error, zh)}</p>
			<button class="action frame" onclick={refresh}>{zh ? '重新读取' : 'Reload'}</button>
		{:else if source.isPending || (!content && !plan)}<p role="status">
				{zh ? '正在核对项目内容…' : 'Checking project content…'}
			</p>
		{:else}
			<div class="entities">
				{#each rows as row (row.id)}
					<div class="entity">
						<button
							class="fold"
							disabled={!row.path}
							aria-expanded={active === row.id}
							onclick={() => (active = active === row.id ? '' : row.id)}
						>
							<span class="label">{entityName(row.kind, zh)}</span>
							<div class="entity-name">
								<strong class="row-name">{row.title || '#' + row.entity}</strong>
								{#if row.operation === 'update' && row.fields?.length}<small>
										{row.fields
											.slice(0, 5)
											.map((key) => fieldName(key, row.kind ?? '', zh))
											.join(' · ')}{row.fields.length > 5 ? '…' : ''}
									</small>{/if}
							</div>
							{#if row.operation}<span class={['operation', row.operation]}>
									{operationName(row.operation, zh)}
								</span>{/if}
							<ChevronDown size={16} />
						</button>
						{#if row.path && active === row.id}<Entity
								{session}
								{lang}
								path={row.path}
								changes={row.fields}
							/>{/if}
					</div>
				{:else}{#if content || route.sheet > 1}<p class="hint">
							{zh ? '本页没有匹配内容。' : 'Nothing matched on this page.'}
						</p>{/if}
				{/each}
			</div>
			<Pager {zh} page={route.sheet} {pages} change={(n) => jump(content, n, route.kind)} />
		{/if}
	{/if}
</section>

<style>
	.version-detail {
		padding: 18px;
	}
	.embedded-detail {
		padding: 0;
		min-width: 0;
	}
	.mobile-return {
		display: none;
	}
	.topline,
	.actions,
	.actions div,
	.apply {
		display: flex;
		align-items: center;
		gap: 6px;
		flex-wrap: wrap;
	}
	.topline {
		font-size: 0.81rem;
		color: var(--muted);
		gap: 10px;
	}
	.serial {
		background: var(--ink);
		color: var(--surface);
		padding: 3px 7px;
	}
	h2 {
		font-size: clamp(1.2rem, 2cqw, 1.7rem);
		margin: 10px 0 15px;
		line-height: 1.26;
	}
	.counts {
		display: grid;
		grid-template-columns: repeat(4, minmax(0, 1fr));
		gap: 1px;
		background: var(--line);
		border: 1px solid var(--line);
	}
	.counts button {
		display: flex;
		align-items: center;
		flex-wrap: wrap;
		gap: 6px;
		min-height: 44px;
		background: var(--surface);
		padding: 9px;
		font-size: 0.81rem;
		overflow-wrap: anywhere;
	}
	.counts button:hover {
		background: var(--paper);
	}
	.counts strong {
		font-size: 1.2rem;
		font-weight: 600;
	}
	.counts button :global(svg) {
		margin-inline-start: auto;
	}
	.bytes {
		padding: 10px 0;
		font-size: 0.81rem;
		color: var(--muted);
		line-height: 1.6;
	}
	.bytes summary {
		cursor: pointer;
		padding: 5px 0;
	}
	.actions {
		padding: 8px 0;
		border-block: 1px solid var(--line);
	}
	.actions div {
		gap: 2px;
	}
	.actions button[aria-pressed='true'] {
		background: var(--ink);
		color: var(--surface);
	}
	.actions .critical {
		margin-inline-start: auto;
	}
	.apply {
		justify-content: space-between;
		margin-block: 10px;
	}
	.kind {
		margin-block: 14px;
		max-width: 290px;
	}
	.entity {
		border-top: 1px solid var(--line);
	}
	.fold {
		display: flex;
		align-items: center;
		gap: 9px;
		text-align: start;
		padding: 12px 4px;
		min-height: 50px;
		width: 100%;
		font-size: 0.89rem;
	}
	.fold:hover {
		background: var(--paper);
	}
	.fold :global(svg) {
		flex: none;
	}
	.fold[aria-expanded='true'] :global(svg) {
		transform: rotate(180deg);
	}
	.entity-name {
		display: grid;
		gap: 5px;
		flex: 1;
		min-width: 0;
	}
	.label,
	.operation {
		font-size: 0.77rem;
		line-height: 1.4;
		padding: 3px 5px;
		flex-shrink: 0;
		max-width: 27%;
		overflow-wrap: anywhere;
	}
	.label {
		color: var(--muted);
		background: var(--paper);
	}
	.operation {
		border-inline-start: 2px solid currentColor;
	}
	.operation.remove {
		color: var(--error);
	}
	.operation.update {
		color: var(--blue);
	}
	.operation.add {
		border-color: var(--ink);
		background: color-mix(in srgb, var(--accent) 18%, var(--surface));
	}
	small {
		font-size: 0.78rem;
		color: var(--muted);
		overflow-wrap: anywhere;
	}
	@container versions (max-width:760px) {
		.mobile-return {
			display: flex;
			padding-inline: 0;
			color: var(--muted);
		}
		.version-detail {
			padding: 12px;
		}
		.actions .action {
			padding: 7px 8px;
		}
	}
	@container versions (max-width:535px) {
		.counts {
			grid-template-columns: repeat(2, minmax(0, 1fr));
		}
		.fold {
			display: grid;
			grid-template-columns: fit-content(45%) minmax(0, 1fr) auto;
			gap: 5px;
			padding-inline: 0;
		}
		.fold .label,
		.fold .operation {
			grid-row: 1;
			justify-self: start;
			max-width: 100%;
		}
		.fold .operation {
			grid-column: 2;
		}
		.fold :global(svg) {
			grid-row: 1;
			grid-column: 3;
		}
		.entity-name {
			grid-row: 2;
			grid-column: 1/-1;
		}
		.actions button:global(.action) {
			font-size: 0.81rem;
		}
	}
</style>
