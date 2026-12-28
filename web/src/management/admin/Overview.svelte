<script lang="ts">
	import { createQuery } from '@tanstack/svelte-query'
	import type { PanelProps } from '../access'
	import { modules } from '../../core/modules'
	import { overview, adminFailure } from './service'
	let { session, lang }: Pick<PanelProps, 'session' | 'lang'> = $props()
	let zh = $derived(lang === 'zh-CN')
	const counts = createQuery(() => overview(session))
</script>

{#if counts.isError}
	<p class="mg-error" role="alert">{adminFailure(counts.error, zh)}</p>
	<button class="action" onclick={() => counts.refetch()}>{zh ? '重试' : 'Retry'}</button>
{:else if counts.data}
	{const item = $derived(counts.data)}
	<section class="mg-stack">
		<div class="mg-line">
			<h2>{zh ? '资源与协作' : 'Resources and collaboration'}</h2>
			<button class="action" onclick={() => counts.refetch()} disabled={counts.isFetching}>
				{zh ? '刷新' : 'Refresh'}
			</button>
		</div>
		<dl class="mg-stats">
			{#each [[zh ? '账号' : 'Accounts', item.users], [zh ? '团队' : 'Teams', item.teams], [zh ? '项目' : 'Projects', item.projects], [zh ? '任务' : 'Tasks', item.tasks], [zh ? '个人授权' : 'User shares', item.shares?.user_shares], [zh ? '团队授权' : 'Team shares', item.shares?.team_shares], [zh ? '链接授权' : 'Link shares', item.shares?.link_shares]] as stat}
				<div>
					<dt>{stat[0]}</dt>
					<dd>{stat[1] ?? '—'}</dd>
				</div>{/each}
		</dl>
	</section>
	{const active = $derived(modules(item))}
	<section class="mg-stack module-section">
		<div class="mg-line">
			<h2>{zh ? '站点功能' : 'Site features'}</h2>
			<span class="mg-muted">Astering / {active.length} · 04</span>
		</div>
		<ul class="module-list">
			{#each [['administration', zh ? '站点管理' : 'Site management', zh ? '管理员可以查看账号、调整角色和移交项目。' : 'Administrators can manage accounts, roles and project ownership.'], ['invitations', zh ? '成员邀请' : 'Member invitations', zh ? '通过限次、限期的邀请链接加入指定团队。' : 'Invite people to selected teams with expiry and usage limits.'], ['time_tracking', zh ? '工时记录' : 'Time tracking', zh ? '成员可为有权访问的任务和项目计时。' : 'Track time for tasks and projects you can access.'], ['activity_log', zh ? '操作日志' : 'Activity logging', zh ? '记录操作种类、时间和相关编号。' : 'Record action types, times and related identifiers.']] as [key, title, description], i}
				<li>
					<span class="number">0{i + 1}</span>
					<div>
						<strong>{title}</strong>
						<p>{description}</p>
					</div>
					<span class={['state', { enabled: active.includes(key) }]}>
						{active.includes(key) ? (zh ? '已开启' : 'On') : zh ? '已关闭' : 'Off'}
					</span>
				</li>
			{/each}
		</ul>
		<details>
			<summary>{zh ? '如何调整功能' : 'How to change features'}</summary>
			<p>
				{zh
					? '由部署维护者在服务器设置 ASTERING_MODULES，重启服务后生效。账号角色和项目权限单独管理。操作日志通过 ASTERING_AUDIT_ENABLED 单独开启。'
					: 'The host can set ASTERING_MODULES and restart the service. Roles and project permissions are managed separately. ASTERING_AUDIT_ENABLED controls activity logging.'}
			</p>
		</details>
	</section>
{:else}<p role="status">{zh ? '正在读取站点概览…' : 'Loading site overview…'}</p>
{/if}

<style>
	.module-section {
		container-type: inline-size;
	}
	.module-list {
		display: grid;
		grid-template-columns: repeat(2, minmax(0, 1fr));
		gap: 1px;
		border: 1px solid var(--line);
		background: var(--line);
		list-style: none;
		margin: 0;
		padding: 0;
	}
	.module-list li {
		background: var(--paper);
		display: grid;
		grid-template-columns: auto minmax(0, 1fr) auto;
		align-items: start;
		gap: 0.6rem;
		padding: 0.9rem;
	}
	.module-section p {
		margin: 0.32rem 0 0;
		font-size: 0.86rem;
		line-height: 1.55;
		color: var(--muted);
		overflow-wrap: anywhere;
	}
	.number {
		border-top: 2px solid;
		font: 600 0.75rem var(--mono, monospace);
		padding-top: 0.25rem;
	}
	.state {
		font-size: 0.78rem;
		padding: 0.15rem 0.42rem;
		color: var(--muted);
		background: var(--dim);
	}
	.enabled {
		background: var(--ink);
		color: var(--paper);
	}
	summary {
		cursor: pointer;
		padding-block: 0.45rem;
		width: fit-content;
	}
	@container (max-width:39rem) {
		.module-list {
			grid-template-columns: 1fr;
		}
	}
</style>
