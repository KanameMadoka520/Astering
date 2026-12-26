<script lang="ts">
	import { createQuery } from '@tanstack/svelte-query'
	import * as sdk from '@sdk/sdk.gen'
	import { check, sensitive, type PanelProps } from './access'
	import { failure, stamp, statusName } from './model'
	import Pager from './Pager.svelte'
	let {
		session,
		lang,
		target,
		back,
	}: Pick<PanelProps, 'session' | 'lang'> & {
		target: { id: number; username: string } | null
		back: () => void
	} = $props()
	let zh = $derived(lang === 'zh-CN'),
		page = $state(1)
	const list = createQuery(() => {
		const query = { page, per_page: 20, ...(target ? { target_id: target.id } : {}) }
		return {
			...sensitive,
			queryKey: ['management', 'events', query],
			queryFn: async ({ signal }) => {
				const result = await sdk.systemAccountsEvents({ client: session.client, signal, query })
				check(session, signal)
				return result.data
			},
		}
	})
</script>

<div class="mg-stack">
	<div class="mg-line">
		<h2>{zh ? '管理记录' : 'Administrative log'}{target ? ' · @' + target.username : ''}</h2>
		<button class="action" onclick={back}>{zh ? '返回账号列表' : 'Back to accounts'}</button>
	</div>
	{#if list.isError}
		<p role="alert" class="mg-error">{failure(list.error, zh)}</p>
		<button class="action" onclick={() => list.refetch()}>{zh ? '重试' : 'Retry'}</button>
	{:else if list.data}
		<div class="mg-items">
			{#each list.data.items ?? [] as log (log.id)}
				<article class="mg-stack">
					<div class="mg-line">
						<strong>@{log.actor_username} → @{log.target_username}</strong>
						<span class="mg-muted">#{log.id} · {stamp(log.created, zh)}</span>
					</div>
					<div class="mg-row">
						<span class="mg-tag">
							{log.action === 'access_revoked'
								? zh
									? '撤销访问'
									: 'Access revoked'
								: log.action === 'status_changed'
									? statusName(log.old_status, zh) + ' → ' + statusName(log.new_status, zh)
									: log.action}
						</span>
						<span>
							{zh
								? '已撤销 ' + log.revoked_sessions + ' 个会话、' + log.revoked_api_tokens + ' 个令牌'
								: log.revoked_sessions + ' sessions and ' + log.revoked_api_tokens + ' tokens revoked'}
						</span>
					</div>
					{#if log.reason}<p>{log.reason}</p>{/if}
				</article>
			{:else}<article>{zh ? '没有符合条件的管理记录。' : 'No administrative activity found.'}</article>{/each}
		</div>
		<Pager {zh} {page} total={list.data.total} pages={list.data.total_pages} go={(n) => (page = n)} />
	{:else}<p role="status">{zh ? '正在读取管理记录…' : 'Loading administrative events…'}</p>{/if}
</div>
