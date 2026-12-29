<script lang="ts">
	import { localize } from '../i18n/messages.svelte'
	import { createQuery } from '@tanstack/svelte-query'
	import {
		ArrowUpRight,
		Link2,
		Link2Off,
		Plus,
		RefreshCw,
		Search,
		ShieldCheck,
		UserMinus,
		Pencil,
		Share2,
		LockKeyhole,
	} from '@lucide/svelte'
	import type { LinkSharing } from '@sdk/types.gen'
	import { formatDate } from '../drive/model'
	import { zoneFor } from '../history/dates'
	import {
		display,
		label,
		role,
		parents,
		inherited,
		type ProjectContext,
		type Prompt,
		type Grant,
		type Tab,
	} from './model'
	import { grant, grants, ancestorGrants, revokeLink } from './service'
	import Issue from '../shell/Issue.svelte'
	import AccessForm from './AccessForm.svelte'
	import ShareLink from './ShareLink.svelte'
	import Confirm from './Confirm.svelte'
	import Pager from './Pager.svelte'
	import Ancestors from './Ancestors.svelte'
	let {
		nav,
		session,
		lang,
		project,
		projects,
		tab,
		refresh,
		openingViews,
	}: ProjectContext & {
		tab: Tab
		refresh: (ownAccessChanged?: boolean) => Promise<void>
		openingViews: Map<number, number>
	} = $props()
	let zh = $derived(lang === 'zh-CN')
	let zone = $derived(zoneFor(session.user.settings?.timezone))
	let filter = $state(''),
		query = $state(''),
		page = $state(1)
	let adding = $state(false),
		editing = $state.raw<Grant>(),
		link = $state<number>(),
		prompt = $state.raw<Prompt>()
	let lineage = $derived(parents(project, projects))
	const list = createQuery(() => grants(session, project.id!, tab, query, page))
	const sources = createQuery(() =>
		ancestorGrants(session, tab === 'link' ? [] : lineage.list, tab === 'team' ? 'team' : 'user'),
	)
	let incomplete = $derived(lineage.incomplete || !sources.isSuccess || sources.data?.some((s) => s.failed))
	let items = $derived(list.data?.items ?? [])
	let existing = $derived([
		...items.map((g) => g.item.id!),
		...(tab === 'user' && project.owner?.id ? [project.owner.id] : []),
	])
	let roster = $derived(items.map((entry) => ({ entry, up: inherited(sources.data ?? [], entry) })))
	let addLabel = $derived(
		tab === 'link'
			? localize('project.share.links.create', zh ? '新建链接' : 'Create link')
			: tab === 'team'
				? zh
					? '共享给团队'
					: 'Share with a team'
				: zh
					? '共享给用户'
					: 'Share with a user',
	)
	let done = $state(false)
	let ownAccessChanged = false
	const isSelf = (entry: Pick<Grant, 'kind' | 'item'>) =>
		entry.kind === 'user' && entry.item.id === session.user.id
	let message = $state('')
	$effect(() => {
		const q = filter.trim()
		const timer = setTimeout(() => {
			if (q !== query) {
				query = q
				page = 1
			}
		}, 240)
		return () => clearTimeout(timer)
	})
	async function finish(result: 'cancel' | 'saved' | 'failed') {
		adding = false
		editing = undefined
		link = undefined
		prompt = undefined
		if (result === 'cancel') return
		if (result === 'failed') {
			void refresh()
			return
		}
		if (ownAccessChanged) {
			ownAccessChanged = false
			await refresh(true)
			return
		}
		if (query || page !== 1) {
			filter = query = ''
			page = 1
		} else await list.refetch()
		message = zh ? '已保存共享设置。' : 'Sharing settings saved.'
	}
	function remove(item: Grant) {
		done = false
		const mine = isSelf(item)
		const from = inherited(sources.data ?? [], item)
		const remaining = from
			? zh
				? '上级项目「' + from.project.title + '」仍授予' + role(from.level, true) + '权限。'
				: 'The parent ' + from.project.title + ' still grants ' + role(from.level, false) + ' access.'
			: incomplete
				? zh
					? '部分继承权限无法确认。'
					: 'Some inherited permissions cannot be verified.'
				: ''
		prompt = {
			title: zh ? '撤销直接权限' : 'Revoke direct permission',
			label: zh ? '撤销权限' : 'Revoke access',
			danger: true,
			text:
				label(item, zh) +
				' · ' +
				(mine
					? zh
						? '这会撤销你自己的直接权限。若无其他授权，你将离开该项目。'
						: 'This removes your own access grant. If you have no other access, you will leave the project.'
					: '') +
				' ' +
				remaining +
				(zh
					? '仅取消本项目的直接授权。其他团队或上级授权可能仍有效。如果不再有权限，相关任务指派、订阅和 Webhook 将被清理。'
					: 'Only this direct grant is removed. Other team or inherited access may remain. Assignments, subscriptions and webhooks will be cleaned up if no access remains.'),
			execute: async () => {
				await grant(session, project, { direct: item, permission: null })
				ownAccessChanged = mine
				done = true
			},
		}
	}
	function removeLink(current: LinkSharing) {
		done = false
		prompt = {
			title: zh ? '停用分享链接' : 'Revoke link',
			label: zh ? '停用链接' : 'Revoke link',
			danger: true,
			text:
				(current.name || '#' + current.id) +
				' · ' +
				(zh
					? '此链接立即失效，已打开链接的访客也将失去访问权限。若要再次分享，需要创建新链接。'
					: 'This link stops working immediately, including for current visitors. To share again, create a new link.'),
			execute: async () => {
				await revokeLink(session, project.id!, current.id!)
				openingViews.delete(current.id!)
				done = true
			},
		}
	}
</script>

<article class="sharing-panel access">
	<div class="sharing-bar">
		<label class="sharing-search">
			<Search size={16} /><input
				type="search"
				aria-label={zh ? '检索已授权对象' : 'Search access list'}
				placeholder={tab === 'link'
					? zh
						? '搜索链接备注'
						: 'Link name'
					: tab === 'user'
						? zh
							? '搜索用户名'
							: 'Username'
						: zh
							? '搜索团队名称'
							: 'Team name'}
				bind:value={filter}
			/>
		</label>
		<button
			class="icon-key"
			aria-label={zh ? '刷新权限' : 'Refresh permissions'}
			onclick={() => refresh()}
			disabled={list.isFetching}
		>
			<RefreshCw size={16} />
		</button>
		{#if tab === 'team'}<button class="action frame" onclick={() => nav.go('/teams')}>
				{zh ? '管理团队' : 'Manage teams'}<ArrowUpRight size={14} />
			</button>{/if}
		<button class="action solid" onclick={() => (adding = true)}>
			{#if tab === 'link'}<Plus size={16} />{:else}<Share2 size={16} />{/if}{addLabel}
		</button>
	</div>
	{#if list.isError}<Issue {lang} error={list.error} retry={() => refresh()} />
	{:else if !list.data}<p role="status">{zh ? '正在读取共享记录…' : 'Loading sharing records…'}</p>
	{:else}
		{#if message}<p role="status" class="notice">{message}</p>{/if}
		<div class="section-title">
			<h2>
				{tab === 'link'
					? localize('project.share.links.title', zh ? '访客链接' : 'Guest links')
					: zh
						? '直接授权'
						: 'Direct grants'}
			</h2>
			<span class="digits">{list.data.total}</span>
		</div>
		{#if tab === 'link'}
			<p class="hint">
				{zh
					? '访客只能进入此项目，不能进入上级或子项目，也不能再次授权给其他人。'
					: 'Visitors can only enter this project. They cannot open its parents or children or grant access to others.'}
			</p>
			{#each list.data.links as item (item.id)}
				<div class="sharing-record">
					<div class="sharing-person">
						<strong class="row-name">{item.name || '#' + item.id}</strong>
						<small class="row-name">
							{formatDate(item.created, lang, zone, true)}{item.shared_by
								? ' · ' + display(item.shared_by)
								: ''}
						</small>
					</div>
					<small class="security">
						{#if item.sharing_type === 2}<LockKeyhole size={15} />{zh
								? '密码保护'
								: 'Password protected'}{:else}{zh ? '无需密码' : 'No password'}{/if}
					</small>
					<span class={['role', { admin: item.permission === 2, edit: item.permission === 1 }]}>
						{role(item.permission, zh)}
					</span>
					<div class="sharing-actions">
						<button class="action frame" onclick={() => (link = item.id)}>
							<Link2 size={15} />{zh ? '获取链接' : 'Get link'}
						</button>
						<button class="action critical" onclick={() => removeLink(item)}>
							<Link2Off size={15} />{zh ? '停用' : 'Revoke'}
						</button>
					</div>
				</div>
			{:else}<p class="empty">
					{query
						? zh
							? '没有找到匹配的链接。'
							: 'No matching links.'
						: zh
							? '尚未分享链接。'
							: 'No links have been shared.'}
				</p>{/each}
		{:else}
			{#each roster as row (row.entry.item.id)}
				<div class="sharing-record">
					<div class="sharing-person">
						<strong class="row-name">{label(row.entry, zh)}</strong>
						{#if row.up}<small class="row-name">
								{zh ? '上级授权' : 'Parent grant'} · {row.up.project.title} · {role(row.up.level, zh)}
							</small>{/if}
					</div>
					<span
						class={[
							'role',
							{ admin: row.entry.item.permission === 2, edit: row.entry.item.permission === 1 },
						]}
					>
						{#if row.entry.item.permission === 2}<ShieldCheck size={14} />{/if}{role(
							row.entry.item.permission,
							zh,
						)}
					</span>
					{#if row.entry.kind !== 'user' || row.entry.item.id !== project.owner?.id}
						<div class="sharing-actions">
							<button class="action frame" onclick={() => (editing = row.entry)}>
								<Pencil size={15} />{zh ? '调整权限' : 'Edit role'}
							</button>
							<button class="action critical" onclick={() => remove(row.entry)}>
								<UserMinus size={15} />{zh ? '撤销' : 'Revoke'}
							</button>
						</div>
					{/if}
				</div>
			{:else}<p class="empty">
					{query
						? zh
							? '没有找到匹配的直接授权。'
							: 'No matching direct grants.'
						: zh
							? '尚未直接授权。'
							: 'No direct grants.'}
				</p>{/each}
		{/if}
		<Pager {zh} {page} pages={list.data.pages} change={(n) => (page = n)} />
	{/if}
</article>
{#if tab !== 'link' && (lineage.incomplete || lineage.list.length)}
	<div class="section-title"><h2>{zh ? '上级项目授权' : 'Parent projects'}</h2></div>
	<p class="hint">
		{zh
			? '同一对象的上级管理权限优先保留，其他权限以最近的直接授权为准。用户也可能通过团队获得访问权。'
			: 'Management access from any ancestor is retained. Otherwise the nearest direct grant applies. People can also have access via teams.'}
	</p>
	{#if sources.isPending}<p role="status">{zh ? '正在核对继承权限…' : 'Checking inherited grants…'}</p>
	{:else if incomplete}<p class="notice">
			{zh
				? '部分上级项目不可见或加载失败，无法确认所有权限。'
				: 'Some parents are hidden or failed to load. Not all grants can be verified.'}
		</p>{/if}
	{#if sources.isSuccess}{#each sources.data as source (source.project.id)}<Ancestors
				{source}
				{zh}
				{tab}
				{nav}
				current={project}
				retry={() => sources.refetch()}
			/>{/each}{/if}
{/if}
{#if tab === 'link' && (adding || link)}
	<ShareLink
		{nav}
		{session}
		{lang}
		{project}
		id={link}
		{openingViews}
		finish={(r) => {
			adding = false
			link = undefined
			if (r) void refresh()
		}}
	/>
{:else if tab !== 'link' && (adding || editing)}
	<AccessForm
		{nav}
		{session}
		{lang}
		subject={project.title || '#' + project.id}
		kind={tab}
		{existing}
		{editing}
		submit={async (target, level) => {
			await grant(
				session,
				project,
				editing ? { direct: editing, permission: level } : { add: target, permission: level },
			)
			ownAccessChanged = isSelf(target)
		}}
		{finish}
	/>
{/if}
{#if prompt}<Confirm
		{prompt}
		{nav}
		{lang}
		close={(failed) => finish(failed ? 'failed' : done ? 'saved' : 'cancel')}
	/>{/if}

<style>
	.access {
		padding: 0 18px 14px;
	}
	.section-title,
	.security {
		display: flex;
		align-items: center;
		gap: 7px;
		flex-wrap: wrap;
	}
	.section-title {
		margin: 18px 0 10px;
	}
	.section-title h2 {
		font-size: 1.04rem;
		line-height: 1.35;
		margin: 0;
	}
	.section-title .digits {
		background: var(--paper);
		font-size: 0.82rem;
		padding: 2px 6px;
	}
	.empty {
		color: var(--muted);
		padding: 8px 0;
	}
	.access .notice {
		margin: 10px 0;
	}
	@container sharing (max-width:580px) {
		.access {
			padding: 0 12px 10px;
		}
	}
</style>
