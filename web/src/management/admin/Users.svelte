<script lang="ts">
	import { localize } from '../../i18n/messages.svelte'
	import { createQuery } from '@tanstack/svelte-query'
	import { Search, Plus } from '@lucide/svelte'
	import type { AdminUser } from '@sdk/types.gen'
	import { users, adminFailure } from './service'
	import type { PanelProps } from '../access'
	import { stamp, statusName } from '../model'
	import Pager from '../Pager.svelte'
	import User from './User.svelte'
	let { session, lang, nav }: PanelProps = $props()
	let zh = $derived(lang === 'zh-CN'),
		q = $state(''),
		search = $state(''),
		page = $state(1),
		selected = $state.raw<AdminUser | null>(),
		done = $state('')
	const list = createQuery(() => users(session, page, search, selected === undefined))
	function edit(target: AdminUser | null) {
		selected = target
		done = ''
	}
</script>

<div class="mg-stack">
	<form
		class="mg-block mg-line"
		onsubmit={(e) => {
			e.preventDefault()
			search = q.trim()
			page = 1
		}}
	>
		<label style="flex:1 1 270px">
			{zh ? '搜索用户' : 'Search users'}<input
				type="search"
				bind:value={q}
				maxlength="250"
				placeholder={zh ? '用户名或邮箱' : 'Username or email'}
			/>
		</label>
		<div class="mg-actions">
			<button class="action"><Search size={16} />{zh ? '搜索' : 'Search'}</button>
			<button type="button" class="action primary" onclick={() => edit(null)}>
				<Plus size={16} />{localize('admin.users.createTitle', zh ? '创建用户' : 'Create user')}
			</button>
		</div>
	</form>
	{#if done}<p class="mg-safe" role="status">{done}</p>{/if}
	{#if list.isError}<p class="mg-error" role="alert">{adminFailure(list.error, zh)}</p>
		<button class="action" onclick={() => list.refetch()}>{localize('sharing.retry', zh ? '重试' : 'Retry')}</button>
	{:else if list.data}
		<Pager {zh} {page} total={list.data.total} pages={list.data.total_pages} go={(value) => (page = value)} />
		<div class="mg-items">
			{#each list.data.items ?? [] as row (row.id)}
				<article class="mg-line">
					<div>
						<strong>{row.name || row.username}</strong> · <span class="mg-count">#{row.id}</span>
						<p>@{row.username} · {row.email ?? '—'}</p>
						<small>
							{row.auth_provider || (zh ? '本地账号' : 'Local')} · {zh ? '注册于' : 'Joined'}
							{stamp(row.created, zh)}
						</small>
					</div>
					<div class="mg-actions">
						<span class="mg-tag">{statusName(row.status, zh)}</span>
						{#if row.is_admin}<span class="mg-tag">{zh ? '站点管理员' : 'Site admin'}</span>{/if}
						{#if row.bot_owner_id}<span class="mg-tag">
								{zh ? '机器人 · 所有者' : 'Bot · Owner'} #{row.bot_owner_id}
							</span>{/if}
						<button class="action" onclick={() => nav.go('/admin/projects?owner_id=' + row.id)}>
							{zh ? '所属项目' : 'Owned projects'}
						</button>
						{#if row.id === session.user.id}<button
								class="action"
								onclick={() => nav.go('/user/settings/general')}
							>
								{zh ? '个人设置' : 'Settings'}
							</button>
						{:else if 'is_protected' in row && row.is_protected}
							<span class="mg-tag">{zh ? '部署维护账号 · 受保护' : 'Protected operator'}</span>
						{:else}<button
								class="action solid"
								onclick={() => edit(row)}
								disabled={!row.id || !row.username || list.isFetching}
							>
								{zh ? '管理' : 'Manage'}
							</button>{/if}
					</div>
				</article>
			{:else}<article>{zh ? '未找到匹配的用户。' : 'No matching users.'}</article>{/each}
		</div>
	{:else}<p role="status">{zh ? '正在读取用户…' : 'Reading users…'}</p>{/if}
</div>
{#if selected !== undefined}
	<User
		{session}
		{lang}
		user={selected}
		close={(next) => {
			selected = undefined
			done = next ?? ''
		}}
	/>
{/if}
