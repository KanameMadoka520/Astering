<script lang="ts">
	import { localize } from '../../i18n/messages.svelte'
	import { createQuery } from '@tanstack/svelte-query'
	import type { PanelProps } from '../access'
	import { Layers, Users, FolderClosed, ListChecks, RotateCw, ArrowUpRight } from '@lucide/svelte'
	import { modules } from '../../core/modules'
	import { overview, adminFailure } from './service'
	let { session, lang, nav }: PanelProps = $props()
	let zh = $derived(lang === 'zh-CN')
	const format = $derived(new Intl.NumberFormat(lang))
	const counts = createQuery(() => overview(session))
</script>

{#if counts.isError}
	<p class="mg-error" role="alert">{adminFailure(counts.error, zh)}</p>
	<button class="action" onclick={() => counts.refetch()}>{localize('sharing.retry', zh ? '重试' : 'Retry')}</button>
{:else if counts.data}
	{const item = $derived(counts.data)}
	{const totals = $derived([
		{ label: zh ? '账号' : 'Accounts', count: item.users, icon: Users, path: '/admin/users' },
		{ label: zh ? '团队' : 'Teams', count: item.teams, icon: Layers },
		{ label: localize('project.projects', zh ? '项目' : 'Projects'), count: item.projects, icon: FolderClosed, path: '/admin/projects' },
		{ label: localize('quickActions.tasks', zh ? '任务' : 'Tasks'), count: item.tasks, icon: ListChecks },
	])}
	{const shares = $derived([
		{ label: zh ? '个人授权' : 'User shares', count: item.shares?.user_shares },
		{ label: zh ? '团队授权' : 'Team shares', count: item.shares?.team_shares },
		{ label: zh ? '链接授权' : 'Link shares', count: item.shares?.link_shares },
	])}
	{const sum = $derived(shares.reduce((v, s) => v + (s.count ?? 0), 0))}
	<section class="mg-stack resources">
		<div class="mg-line">
			<h2>{zh ? '资源与协作' : 'Resources and collaboration'}</h2>
			<button class="action" onclick={() => counts.refetch()} disabled={counts.isFetching}>
				<RotateCw size={15} />{counts.isFetching ? (zh ? '正在刷新' : 'Updating') : zh ? '刷新' : 'Refresh'}
			</button>
		</div>
		<div class="overview-grid">
			<dl class="quantities">
				{#each totals as total}
					<div>
						<dt>
							<total.icon size={16} />
							{#if total.path}
								<button onclick={() => nav.go(total.path!)}>{total.label}<ArrowUpRight size={14} /></button>
							{:else}{total.label}{/if}
						</dt>
						<dd>{total.count == null ? '—' : format.format(total.count)}</dd>
					</div>
				{/each}
			</dl>
			<div class="shares">
				<div class="summary">
					<h3>{zh ? '项目共享' : 'Project sharing'}</h3>
					<span class="mg-count">{format.format(sum)} {zh ? '项授权' : 'grants'}</span>
				</div>
				<div class="stacked" aria-hidden="true">
					{#each shares as entry}<div style:flex-grow={entry.count ?? 0}></div>{/each}
				</div>
				<dl>
					{#each shares as entry}
						<div>
							<dt>{entry.label}</dt>
							<dd>{entry.count == null ? '—' : format.format(entry.count)}</dd>
						</div>
					{/each}
				</dl>
			</div>
		</div>
	</section>
	{const active = $derived(modules(item))}
	<section class="mg-stack module-section">
		<div class="mg-line">
			<h2>{zh ? '站点功能' : 'Site features'}</h2>
			<span class="mg-muted">{zh ? '已开启' : 'Enabled'} {active.length} / 4</span>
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
	.overview-grid {
		display: grid;
		grid-template-columns: minmax(0, 1.65fr) minmax(20rem, 1fr);
		gap: 0.85rem;
	}
	.quantities,
	.shares dl {
		display: grid;
		grid-template-columns: repeat(4, minmax(0, 1fr));
	}
	.quantities {
		border-top: 3px solid var(--ink);
		background: var(--surface);
		box-shadow: inset 0 0 0 1px var(--line);
	}
	.quantities > div {
		display: grid;
		align-content: space-between;
		gap: 12px;
		padding: 1rem;
		position: relative;
	}
	.quantities > div + div {
		border-inline-start: 1px solid var(--line);
	}
	.quantities > div:has(button:hover),
	.quantities > div:focus-within {
		background: color-mix(in srgb, var(--accent) 12%, transparent);
	}
	.quantities dt,
	.quantities button,
	.summary {
		display: flex;
		align-items: center;
		gap: 7px;
		color: var(--ink);
		font-weight: 600;
	}
	.quantities button {
		padding: 0;
		text-align: start;
		overflow-wrap: anywhere;
		flex-wrap: wrap;
	}
	.quantities button::after {
		content: '';
		position: absolute;
		inset: 0;
	}
	.quantities button:focus-visible {
		outline: none;
	}
	.quantities button:focus-visible::after {
		outline: 2px solid var(--blue);
		outline-offset: -3px;
	}
	.quantities dd {
		font: 550 clamp(1.05rem, 2cqw, 1.65rem)/1.2 var(--mono);
		letter-spacing: -0.06em;
		overflow-wrap: anywhere;
	}
	.shares {
		background: var(--hot);
		color: #f5f5f3;
		box-shadow: inset 0 0 0 1px color-mix(in srgb, currentColor 18%, transparent);
		padding: 0.8rem 1rem;
		display: grid;
		gap: 10px;
	}
	.summary {
		color: inherit;
		justify-content: space-between;
		flex-wrap: wrap;
	}
	.shares dl {
		grid-template-columns: repeat(3, minmax(0, 1fr));
		gap: 5px;
	}
	.shares dt {
		display: flex;
		gap: 5px;
		align-items: center;
		color: inherit;
	}
	.shares dd {
		font: 500 0.9rem var(--mono);
		margin-top: 4px;
	}
	.shares dt::before,
	.stacked > div {
		background: var(--mark);
	}
	.shares dt::before {
		content: '';
		height: 7px;
		flex: 0 0 7px;
	}
	.shares div:nth-child(1) {
		--mark: #ffef00;
	}
	.shares div:nth-child(2) {
		--mark: #8ad8ff;
	}
	.shares div:nth-child(3) {
		--mark: #ff906c;
	}
	.stacked {
		display: flex;
		height: 7px;
		background: repeating-linear-gradient(115deg, #858b8e 0 1px, transparent 1px 5px);
	}
	.stacked > div {
		flex-basis: 0;
	}
	@container (max-width:59rem) {
		.overview-grid {
			grid-template-columns: minmax(0, 1fr);
		}
		.quantities > div {
			padding: 0.6rem;
			gap: 6px;
		}
	}
	@container (max-width:32rem) {
		.quantities {
			grid-template-columns: repeat(2, minmax(0, 1fr));
		}
		.quantities > div:nth-child(3) {
			border-inline-start: 0;
		}
		.quantities > div:nth-child(n + 3) {
			border-block-start: 1px solid var(--line);
		}
		.shares {
			padding: 0.65rem;
		}
	}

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
		background: var(--surface);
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
		background: var(--accent);
		color: var(--hot);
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
