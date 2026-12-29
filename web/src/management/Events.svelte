<script lang="ts">
	import { localize } from '../i18n/messages.svelte'
	import { createQuery } from '@tanstack/svelte-query'
	import * as sdk from '@sdk/sdk.gen'
	import { Failure } from '../core/session'
	import { check, sensitive, type PanelProps } from './access'
	import { readFailure, stamp, statusName, units } from './model'
	import Pager from './Pager.svelte'
	let {
		session,
		lang,
		target,
		denied,
		back,
	}: Pick<PanelProps, 'session' | 'lang'> & {
		target: { id: number; username: string } | null
		back: () => void
		denied: () => void
	} = $props()
	let zh = $derived(lang === 'zh-CN'),
		page = $state(1)
	let counts = $state.raw<{ total?: number; pages?: number }>()
	const list = createQuery(() => {
		const owner = session
		const query = { page, per_page: 20, ...(target ? { target_id: target.id } : {}) }
		return {
			...sensitive,
			queryKey: ['management', 'events', owner.user.id, query],
			queryFn: async ({ signal }) => {
				const result = await sdk.systemAccountsEvents({ client: owner.client, signal, query })
				check(owner, signal)
				return result.data
			},
		}
	})
	$effect(() => {
		if (list.isError) {
			counts = undefined
			if (list.error instanceof Failure && list.error.status === 403) denied()
		} else if (list.data) {
			counts = { total: list.data.total, pages: list.data.total_pages }
		}
	})
</script>

<div class="mg-stack">
	<div class="mg-line">
		<h2>{zh ? '管理记录' : 'Administrative log'}{target ? ' · @' + target.username : ''}</h2>
		<button class="action" onclick={back}>{zh ? '返回账号列表' : 'Back to accounts'}</button>
	</div>
	{#if list.isError}
		<p role="alert" class="mg-error">{readFailure(list.error, zh)}</p>
		<button class="action" onclick={() => list.refetch()}>{localize('sharing.retry', zh ? '重试' : 'Retry')}</button>
	{:else if list.data && !list.isFetching}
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
								? '已撤销 ' +
									(log.revoked_sessions ?? '—') +
									' 个会话、' +
									(log.revoked_api_tokens ?? '—') +
									' 个令牌'
								: units(log.revoked_sessions, 'session') +
									' and ' +
									units(log.revoked_api_tokens, 'token') +
									' revoked'}
						</span>
					</div>
					{#if log.reason}<p>{log.reason}</p>{/if}
				</article>
			{:else}<article>{zh ? '没有符合条件的管理记录。' : 'No administrative activity found.'}</article>{/each}
		</div>
	{:else}<p role="status">{zh ? '正在读取管理记录…' : 'Loading administrative events…'}</p>{/if}
	{#if counts && !list.isError}
		<Pager {zh} {page} {...counts} busy={list.isFetching} go={(n) => (page = n)} />
	{/if}
</div>
