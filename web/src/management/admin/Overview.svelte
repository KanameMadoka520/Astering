<script lang="ts">
	import { createQuery } from '@tanstack/svelte-query'
	import type { PanelProps } from '../access'
	import { stamp } from '../model'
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
	{#if item.license}
		<section class="mg-block mg-stack">
			<h2>{zh ? '站点许可' : 'Instance license'}</h2>
			{#if item.license.last_check_failed}<p role="status" class="mg-caution">
					{zh
						? '上次许可检查未成功，请检查授权服务连接。'
						: 'The latest check failed. Verify the connection to the licensing service.'}
				</p>{/if}
			<dl class="mg-stats">
				<div>
					<dt>{zh ? '账号额度' : 'User limit'}</dt>
					<dd>{item.license.max_users || '—'}</dd>
				</div>
				<div>
					<dt>{zh ? '最近验证' : 'Last validated'}</dt>
					<dd>{stamp(item.license.validated_at, zh)}</dd>
				</div>
				<div>
					<dt>{zh ? '到期时间' : 'Expiry'}</dt>
					<dd>{stamp(item.license.expires_at, zh)}</dd>
				</div>
			</dl>
			<div class="mg-row">
				{#each item.license.features ?? [] as feature}
					<span class="mg-tag">
						{(
							{
								admin_panel: zh ? '管理面板' : 'Admin panel',
								audit_logs: zh ? '审计日志' : 'Audit logs',
								user_invites: zh ? '邀请链接' : 'Invitations',
								time_tracking: zh ? '工时追踪' : 'Time tracking',
							} as Record<string, string>
						)[feature] ?? feature}
					</span>
				{/each}
			</div>
			<p class="mg-muted">{zh ? '实例编号' : 'Instance ID'} · {item.license.instance_id ?? '—'}</p>
		</section>
	{/if}
{:else}<p role="status">{zh ? '正在读取站点概览…' : 'Loading site overview…'}</p>
{/if}
