<script lang="ts">
	import { localize } from '../../i18n/messages.svelte'
	import { createQuery } from '@tanstack/svelte-query'
	import * as sdk from '@sdk/sdk.gen'
	import { onDestroy } from 'svelte'
	import { Plus } from '@lucide/svelte'
	import type { UserInviteLink } from '@sdk/types.gen'
	import { invites, adminFailure } from './service'
	import { stamp } from '../model'
	import { check, type PanelProps } from '../access'
	import Pager from '../Pager.svelte'
	import Invitation from './Invitation.svelte'
	let { session, lang, nav }: PanelProps = $props(),
		zh = $derived(lang === 'zh-CN')
	let page = $state(1),
		search = $state(''),
		q = $state(''),
		selected = $state.raw<UserInviteLink>(),
		dialog = $state<HTMLDialogElement>(),
		creating = $state(false),
		busy = $state(false),
		error = $state(''),
		done = $state('')
	const ctl = new AbortController()
	onDestroy(() => ctl.abort())
	const list = createQuery(() => invites(session, page, q, !creating && !selected))
	async function revoke() {
		if (!selected?.id || busy) return
		const id = selected.id
		busy = true
		error = ''
		try {
			await sdk.adminInviteLinksDelete({ client: session.client, path: { id }, signal: ctl.signal })
			check(session, ctl.signal)
			done = zh ? '已撤销邀请链接。' : 'Invitation revoked.'
			dialog?.close()
			if (page > 1 && list.data?.items?.length === 1) page--
		} catch (e) {
			error = adminFailure(e, zh)
		} finally {
			busy = false
		}
	}
</script>

<div class="mg-stack">
	<div class="mg-line">
		<p>{zh ? '每个链接仅在创建时显示一次。' : 'The link is only shown at creation.'}</p>
		<button
			class="action primary"
			onclick={() => {
				done = ''
				creating = true
			}}
		>
			<Plus size={16} />{zh ? '新建邀请' : 'Create invitation'}
		</button>
	</div>
	<form
		class="mg-search-row"
		role="search"
		onsubmit={(e) => {
			e.preventDefault()
			page = 1
			q = search.trim()
		}}
	>
		<input
			type="search"
			maxlength="250"
			bind:value={search}
			aria-label={zh ? '邀请名称' : 'Invitation name'}
			placeholder={zh ? '按邀请名称查找' : 'Find invitations by name'}
		/>
		<button class="action">{zh ? '搜索' : 'Search'}</button>
		{#if q}<button
				type="button"
				class="action"
				onclick={() => {
					search = ''
					q = ''
					page = 1
				}}
			>
				{zh ? '清除' : 'Clear'}
			</button>{/if}
	</form>
	{#if done}<p class="mg-safe" role="status">{done}</p>{/if}
	{#if list.isError}<p class="mg-error" role="alert">{adminFailure(list.error, zh)}</p>
		<button class="action" onclick={() => list.refetch()}>{localize('sharing.retry', zh ? '重试' : 'Retry')}</button>
	{:else if list.data}
		<Pager {page} {zh} total={list.data.total} pages={list.data.total_pages} go={(n) => (page = n)} />
		<div class="mg-items">
			{#each list.data.items ?? [] as row (row.id)}
				<article class="mg-line">
					<div>
						<strong>{row.name}</strong> · <span class="mg-count">#{row.id}</span>
						<p>
							{zh ? '已使用' : 'Uses'}
							{row.uses ?? 0} / {row.max_uses ?? '∞'} · {row.expires_at
								? (zh ? '到期时间 ' : 'Expires ') + stamp(row.expires_at, zh)
								: zh
									? '长期有效'
									: 'No expiry'}
						</p>
						{#if row.teams?.length}<p>
								{zh ? '团队' : 'Teams'} · {row.teams.map((team) => team.name).join(' · ')}
							</p>{/if}
						{#if row.skip_email_confirm}<span class="mg-tag mg-warn">
								{zh ? '跳过邮箱验证' : 'Email verification skipped'}
							</span>{/if}
						<small>
							{row.created_by?.username ? '@' + row.created_by.username + ' · ' : ''}{stamp(row.created, zh)}
						</small>
					</div>
					<button
						class="action"
						disabled={list.isFetching || !row.id}
						onclick={() => {
							selected = row
							done = ''
							error = ''
							dialog?.showModal()
						}}
					>
						{zh ? '撤销链接' : 'Revoke link'}
					</button>
				</article>
			{:else}<article>
					{q
						? zh
							? '未找到匹配的邀请。'
							: 'No matching invitations.'
						: zh
							? '还没有邀请链接。'
							: 'No invitations yet.'}
				</article>{/each}
		</div>
	{:else}<p role="status">{zh ? '正在读取邀请记录…' : 'Reading invitations…'}</p>{/if}
</div>
<dialog
	class="mg-modal"
	bind:this={dialog}
	aria-labelledby="revoke-invite"
	onclose={() => (selected = undefined)}
	oncancel={(e) => {
		if (busy) e.preventDefault()
	}}
>
	<div class="mg-stack">
		<h2 id="revoke-invite">{zh ? '撤销邀请' : 'Revoke invitation'} · {selected?.name} #{selected?.id}</h2>
		<p>
			{zh
				? '链接将立即失效。已经注册的账号和团队关系会保留。'
				: 'The link stops working immediately. Existing accounts and memberships are preserved.'}
		</p>
		{#if error}<p class="mg-error" role="alert">{error}</p>{/if}
		<div class="mg-actions">
			<button class="action" disabled={busy} onclick={() => dialog?.close()}>{localize('misc.cancel', zh ? '取消' : 'Cancel')}</button>
			<button class="action mg-danger" disabled={busy} onclick={revoke}>
				{zh ? '确认撤销' : 'Confirm revocation'}
			</button>
		</div>
	</div>
</dialog>
{#if creating}<Invitation
		{session}
		{lang}
		{nav}
		close={() => {
			creating = false
			page = 1
			q = search = ''
		}}
	/>{/if}
