<script lang="ts">
	import { localize } from '../i18n/messages.svelte'
	import { createQuery } from '@tanstack/svelte-query'
	import { tick } from 'svelte'
	import { Failure } from '../core/session'
	import { UserPlus, Trash2, Search, Pencil, LogOut, RefreshCw, X, ShieldCheck } from '@lucide/svelte'
	import type { TeamReadBody, TeamUser } from '@sdk/types.gen'
	import { type Context, type Prompt, adminCounts, allowedMemberActions, display, label } from './model'
	import { team, removeTeam, invite, membership } from './service'
	import { spaces } from '../compass/api'
	import Issue from '../shell/Issue.svelte'
	import Document from '../editor/Document.svelte'
	import AccessForm from './AccessForm.svelte'
	import Confirm from './Confirm.svelte'
	import Pager from './Pager.svelte'
	import Profile from './Profile.svelte'
	let { nav, session, lang, id, allowPublic }: Context & { id: number; allowPublic: boolean } = $props()
	let zh = $derived(lang === 'zh-CN')
	let editing = $state(false),
		adding = $state(false),
		prompt = $state.raw<Prompt>(),
		deleting = $state(false)
	const stateQuery = createQuery(() => team(session, id))
	let data = $derived(stateQuery.data)
	let lost = $derived(
		stateQuery.isError &&
			stateQuery.error instanceof Failure &&
			[401, 403, 404].includes(stateQuery.error.status),
	)
	let admin = $derived(data?.max_permission === 2),
		me = $derived(session.user.id!)
	const deleteSpaces = createQuery(() => ({
		queryKey: ['sharing', 'team-delete-spaces', id],
		enabled: deleting && admin && !lost,
		staleTime: 0,
		gcTime: 0,
		retry: false,
		queryFn: async ({ signal }) =>
			(await spaces(session).queryFn({ signal })).filter((space) => space.team_id === id),
	}))
	let page = $state(1),
		q = $state(''),
		message = $state(''),
		exit = $state(false)
	let members = $derived(data?.members ?? [])
	let list = $derived(
		members.filter((m) =>
			[m.name, m.username].some((t) => (t ?? '').toLowerCase().includes(q.trim().toLowerCase())),
		),
	)
	let counts = $derived(adminCounts(members))
	let leaving = $state(false)
	let search = $state<HTMLInputElement>()
	let trigger: HTMLButtonElement | undefined
	$effect(() => {
		if (!admin || lost) {
			if (data && !lost && (editing || adding || (prompt && !leaving))) {
				message = zh ? '团队权限已变更，现为普通成员。' : 'Your role changed. You are now a member.'
				void restoreFocus()
			}
			editing = false
			adding = false
			if (!leaving || lost) {
				prompt = undefined
				deleting = false
			}
		}
	})
	async function restoreFocus() {
		const button = trigger
		trigger = undefined
		await tick()
		if (button?.isConnected && !button.disabled) button.focus()
		else search?.focus()
	}
	let admins = $derived(counts.total)
	let rows = $derived(
		list
			.slice((page - 1) * 40, page * 40)
			.map((person) => ({ person, ...allowedMemberActions(data!, person, me, admin, counts) })),
	)
	async function refresh(saved = false) {
		adding = false
		editing = false
		prompt = undefined
		deleting = false
		if (exit) {
			nav.go('/teams', true)
			return
		}
		message = ''
		const res = await stateQuery.refetch()
		if (res.isSuccess && saved) message = zh ? '已保存团队变更。' : 'Team changes saved.'
		if (page > 1 && !rows.length) page = 1
	}
	function remove(current: TeamReadBody) {
		leaving = false
		deleting = true
		prompt = {
			title: zh ? '永久删除团队' : 'Permanently delete team',
			text: zh
				? '此操作会永久删除团队星图的所有空间、内容、图片关联和版本历史。成员将失去由此团队授予的项目权限，邀请将不再加入此团队。项目和成员账号均保留。删除后无法撤销。'
				: 'All team compass spaces, entries, media references and revisions will be permanently deleted. Members lose project access via this team and invitations no longer assign it. Projects and member accounts are kept. This cannot be undone.',
			confirm: current.name || '#' + id,
			label: zh ? '永久删除' : 'Delete permanently',
			danger: true,
			execute: async () => {
				await removeTeam(session, current)
				exit = true
			},
		}
	}
	let done = $state(false)
	function modify(person: TeamUser, toggle: boolean) {
		const me = person.id === session.user.id
		leaving = me && !toggle
		const name = label({ kind: 'user', item: person }, zh)
		const title = toggle
			? person.admin
				? localize('team.edit.makeMember', zh ? '降为成员' : 'Make member')
				: localize('team.edit.makeAdmin', zh ? '设为管理员' : 'Make admin')
			: me
				? zh
					? '退出团队'
					: 'Leave team'
				: zh
					? '移除成员'
					: 'Remove member'
		done = false
		prompt = {
			title,
			label: title,
			danger: !toggle || !!person.admin,
			text:
				name +
				' · ' +
				(toggle
					? person.admin
						? zh
							? '修改后失去管理团队及团队星图的权限。'
							: 'This removes permission to manage the team and its spaces.'
						: zh
							? '可管理该团队的资料、成员和星图，也可以永久删除整个团队。'
							: 'Can manage team settings, members and spaces, and permanently delete this team.'
					: zh
						? '将失去此团队提供的项目和星图权限。如无其他授权，相关任务指派、订阅和 Webhook 将被清理。'
						: 'Access through this team will end for projects and team spaces. Assignments, subscriptions and webhooks will be cleaned up if no access remains.'),
			execute: async () => {
				await membership(session, id, person, toggle)
				exit = !toggle && me
				done = true
			},
		}
	}
</script>

{#if stateQuery.isError && (!data || lost || !(editing || adding || prompt))}<Issue
		{lang}
		error={stateQuery.error}
		retry={() => refresh()}
	/>
{:else if !data}<p role="status">{zh ? '正在读取团队资料…' : 'Loading team profile…'}</p>
{:else if editing}
	<Profile {nav} {session} {lang} {allowPublic} team={data} finish={(saved) => refresh(saved)} />
{:else}
	<div class="team-grid">
		<article class="sharing-panel intro">
			<span class="overline">
				#{id}
				<span class="role">
					{data.is_public && allowPublic ? (zh ? '公开' : 'Public') : zh ? '非公开' : 'Private'}
				</span>
				<span class={['role', { admin }]}>
					{admin
						? localize('team.attributes.admin', zh ? '管理员' : 'Admin')
						: localize('team.attributes.member', zh ? '成员' : 'Member')}
				</span>
			</span>
			<h2 class="row-name">{data.name}</h2>
			{#if data.description}<Document html={data.description} />{/if}
			<div class="summary">
				<svg class="meter" aria-hidden="true" viewBox="0 0 96 64">
					<circle cx="40" cy="32" r="25" fill="none" stroke="var(--line)" stroke-width="9" />
					<circle
						cx="40"
						cy="32"
						r="25"
						fill="none"
						stroke="var(--ink)"
						stroke-width="9"
						pathLength="100"
						stroke-dasharray={(admins / Math.max(1, members.length)) * 100 + ' 100'}
						transform="rotate(-90 40 32)"
					/>
					<circle
						cx="40"
						cy="32"
						r="31"
						fill="none"
						stroke="var(--muted)"
						stroke-width="2"
						pathLength="120"
						stroke-dasharray="0.5 3.5"
					/>
					<path d="M37 32h6m-3 -3v6" stroke="var(--muted)" fill="none" />
					<path d="M40 1V12h-2V1z" fill="var(--accent)" />
					<path d="M55 16 70 3h22" stroke="var(--muted)" fill="none" />
					<rect x="51" y="13" width="7" height="7" stroke="var(--ink)" fill="var(--accent)" />
				</svg>
				<div>
					<strong>{members.length}</strong>{zh ? '团队成员' : members.length === 1 ? 'Member' : 'Members'}
				</div>
				<div><strong>{admins}</strong>{zh ? '管理员' : admins === 1 ? 'Admin' : 'Admins'}</div>
			</div>
			{#if data.external_id}<p class="notice">
					{zh
						? '此团队由外部身份服务同步。成员需要从外部服务移除。'
						: 'Membership removals are controlled by an external identity provider.'}
				</p>{/if}
			{#if admin}
				<div class="sharing-actions">
					<button class="action frame" disabled={stateQuery.isFetching} onclick={() => (editing = true)}>
						<Pencil size={15} />{zh ? '编辑资料' : 'Edit profile'}
					</button>
					<button
						class="action critical"
						disabled={stateQuery.isFetching}
						onclick={(e) => {
							trigger = e.currentTarget
							remove(data!)
						}}
					>
						<Trash2 size={15} />{localize('team.edit.delete.header', zh ? '删除团队' : 'Delete team')}
					</button>
				</div>
			{/if}
		</article>
		<article class="sharing-panel roster">
			<div class="sharing-bar">
				<label class="sharing-search">
					<Search size={16} /><input
						type="search"
						bind:this={search}
						placeholder={zh ? '搜索成员' : 'Find members'}
						aria-label={zh ? '搜索成员' : 'Find members'}
						bind:value={q}
						oninput={() => (page = 1)}
					/>
				</label>
				<button
					class="icon-key"
					aria-label={zh ? '刷新成员' : 'Refresh members'}
					onclick={() => refresh()}
					disabled={stateQuery.isFetching}
				>
					<RefreshCw size={16} />
				</button>
				{#if admin}<button
						class="action solid add-member"
						aria-label={localize('team.edit.addUser', zh ? '添加成员' : 'Add member')}
						disabled={stateQuery.isFetching}
						onclick={(e) => {
							trigger = e.currentTarget
							adding = true
						}}
					>
						<UserPlus size={17} /><span>{localize('team.edit.addUser', zh ? '添加成员' : 'Add member')}</span>
					</button>{/if}
			</div>
			{#if message}<p role="status" class="notice">{message}</p>{/if}
			{#each rows as row (row.person.id)}
				<div class="sharing-record">
					<div class="sharing-person">
						<strong class="row-name">{display(row.person)}{row.me ? (zh ? '（我）' : ' (you)') : ''}</strong>
						<small class="row-name">
							@{row.person.username}{row.person.bot_owner_id ? (zh ? ' · 机器人' : ' · Bot') : ''}
						</small>
					</div>
					{#if row.person.admin}<span class="role admin">
							<ShieldCheck size={14} />{localize('team.attributes.admin', zh ? '管理员' : 'Admin')}
						</span>{/if}
					{#if row.toggle || row.remove}
						<div class="sharing-actions" role="group" aria-label={'@' + row.person.username}>
							{#if row.toggle}<button
									class="action frame"
									disabled={stateQuery.isFetching}
									onclick={(e) => {
										trigger = e.currentTarget
										modify(row.person, true)
									}}
								>
									{row.person.admin
										? localize('team.edit.makeMember', zh ? '降为成员' : 'Make member')
										: localize('team.edit.makeAdmin', zh ? '设为管理员' : 'Make admin')}
								</button>{/if}
							{#if row.remove}<button
									class="action critical"
									disabled={stateQuery.isFetching}
									onclick={(e) => {
										trigger = e.currentTarget
										modify(row.person, false)
									}}
								>
									{#if row.me}<LogOut size={15} />{localize(
											'team.edit.leave.title',
											zh ? '退出' : 'Leave',
										)}{:else}<X size={15} />{zh ? '移除' : 'Remove'}{/if}
								</button>{/if}
						</div>
					{:else if row.lastAdmin && row.me}<small>
							{zh
								? members.length === 1
									? '你是唯一的成员。若要退出，请删除团队。'
									: '退出前，请先将另一位团队成员设为管理员。'
								: members.length === 1
									? 'You are the only member. To leave, delete the team.'
									: 'Appoint another person as admin before leaving.'}
						</small>{/if}
				</div>
			{:else}<p>{zh ? '未找到匹配成员。' : 'No members matched.'}</p>{/each}
			<Pager {zh} {page} pages={Math.ceil(list.length / 40)} change={(n) => (page = n)} />
		</article>
	</div>
	{#if adding && admin}
		<AccessForm
			{nav}
			{session}
			{lang}
			subject={data.name || '#' + id}
			kind="user"
			team
			existing={members.map((m) => m.id!)}
			submit={(person, level) => invite(session, id, person, level === 2)}
			finish={(r) => {
				if (r === 'cancel') adding = false
				else {
					if (r === 'saved') {
						q = ''
						page = 1
					}
					void refresh(r === 'saved')
				}
				void restoreFocus()
			}}
		/>
	{/if}
	{#if prompt}<Confirm
			{prompt}
			{nav}
			{lang}
			checking={deleting && deleteSpaces.isPending}
			close={(failed) => {
				if (failed || exit || done) void refresh(done)
				else {
					prompt = undefined
					deleting = false
				}
				if (!exit) void restoreFocus()
				done = false
			}}
		>
			{#snippet details()}
				{#if deleting}
					{#if deleteSpaces.isPending}<p role="status">
							{zh ? '正在核对团队星图空间…' : 'Checking team Compass spaces…'}
						</p>
					{:else if deleteSpaces.isError}<p class="notice">
							{zh
								? '无法核对团队星图空间。确认删除仍会移除全部团队星图。'
								: 'Could not list team Compass spaces. Deleting the team still removes all its spaces.'}
						</p>
					{:else if deleteSpaces.data?.length}
						<p>{zh ? '你可访问的待删除空间' : 'Spaces you can access that will be deleted'}</p>
						<ul>
							{#each deleteSpaces.data as space (space.id)}<li class="row-name">{space.title}</li>{/each}
						</ul>
					{:else}<p>
							{zh ? '当前没有可供你查看的团队空间。' : 'There are no team spaces visible to you.'}
						</p>{/if}
				{/if}
			{/snippet}
		</Confirm>{/if}
{/if}

<style>
	.team-grid {
		display: grid;
		grid-template-columns: minmax(0, 1fr) minmax(0, 2fr);
		gap: 16px;
		align-items: start;
	}
	.intro,
	.roster {
		padding: 18px;
		min-width: 0;
	}
	.intro h2 {
		font-size: clamp(1.3rem, 2cqw, 2rem);
		line-height: 1.2;
	}
	.summary {
		display: flex;
		flex-wrap: wrap;
		gap: 18px;
		padding: 15px 0;
		margin: 10px 0;
		border-block: 1px solid var(--line);
	}
	.summary .meter {
		width: 88px;
		flex-shrink: 0;
	}
	.summary div {
		font-size: 0.82rem;
		color: var(--muted);
		display: grid;
		gap: 6px;
	}
	.summary strong {
		font: 650 1.65rem var(--mono);
		color: var(--ink);
	}
	.intro .sharing-actions {
		margin-top: 16px;
	}
	.roster .sharing-bar {
		border: 0;
		padding: 0 0 12px;
	}
	@container sharing (max-width:840px) {
		.team-grid {
			grid-template-columns: minmax(0, 1fr);
			gap: 12px;
		}
		.intro,
		.roster {
			padding: 12px;
		}
		.intro h2 {
			margin: 8px 0;
		}
		.summary {
			gap: 14px;
			align-items: center;
			padding: 8px 0;
		}
		.summary strong {
			font-size: 1.15rem;
		}
		.summary div {
			display: flex;
			align-items: center;
			font-size: 0.75rem;
		}
		.summary .meter {
			width: 48px;
		}
	}
	@container sharing (max-width:580px) {
		.intro h2 {
			font-size: 1.15rem;
			text-wrap: balance;
		}
		.intro :global(.prose) {
			font-size: 0.9rem;
			line-height: 1.6;
		}
		.intro :global(.prose > :first-child) {
			margin-block-start: 0;
		}
		.intro :global(.prose > :last-child) {
			margin-block-end: 0;
		}
		.summary {
			gap: 10px;
			margin-block: 8px;
			padding-block: 6px;
		}
		.summary .meter {
			width: 42px;
		}
		.intro .sharing-actions {
			margin-top: 8px;
		}
		.roster .sharing-bar {
			padding-bottom: 6px;
		}
		.roster .sharing-search {
			min-width: min(100%, 125px);
		}
		.roster .sharing-bar > button {
			min-width: 44px;
			min-height: 44px;
		}
	}
	@container sharing (max-width:370px) {
		.roster .sharing-search {
			flex-basis: calc(100% - 52px);
		}
		.roster .add-member {
			width: 100%;
		}
	}
</style>
