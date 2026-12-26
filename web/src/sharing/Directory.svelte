<script lang="ts">
	import { createQuery } from '@tanstack/svelte-query'
	import { ArrowUpRight, UsersRound, Globe2, RefreshCw, Search } from '@lucide/svelte'
	import { type Context } from './model'
	import { directory } from './service'
	import Pager from './Pager.svelte'
	import Issue from '../shell/Issue.svelte'
	import { formatDate } from '../drive/model'
	import { zoneFor } from '../history/dates'
	let { session, lang, nav, allowPublic }: Context & { allowPublic: boolean } = $props()
	let zh = $derived(lang === 'zh-CN')
	let zone = $derived(zoneFor(session.user.settings?.timezone))
	let filter = $state(''),
		query = $state(''),
		page = $state(1),
		include = $state(false)
	const teams = createQuery(() => directory(session, query, allowPublic && include, page))
	let members = $derived(
		new Map(teams.data?.items?.map((t) => [t.id, t.members?.find((m) => m.id === session.user.id)])),
	)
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
</script>

<div class="sharing-bar">
	<label class="sharing-search">
		<Search size={16} /><input
			type="search"
			aria-label={zh ? '搜索团队' : 'Search teams'}
			placeholder={zh ? '搜索团队名称' : 'Team name'}
			bind:value={filter}
		/>
	</label>
	{#if allowPublic}<label class="check">
			<input type="checkbox" bind:checked={include} onchange={() => (page = 1)} />{zh
				? '包含公开团队'
				: 'Include public teams'}
		</label>{/if}
	<span class="digits">{teams.data?.total ?? '–'} {zh ? '个团队' : 'teams'}</span>
	<button
		class="icon-key"
		aria-label={zh ? '刷新团队' : 'Refresh teams'}
		onclick={() => teams.refetch()}
		disabled={teams.isFetching}
	>
		<RefreshCw size={17} />
	</button>
</div>
{#if teams.isError}<Issue {lang} error={teams.error} retry={() => teams.refetch()} />
{:else if teams.isPending}<p role="status">{zh ? '正在读取团队名录…' : 'Loading team directory…'}</p>
{:else}
	<div class="directories">
		{#each teams.data.items ?? [] as team (team.id)}
			<article class="sharing-panel">
				<div class="identity">
					<span class="digits">#{team.id}</span>
					{#if team.is_public && allowPublic}<Globe2 size={15} />{zh ? '公开' : 'Public'}{/if}
					{#if members.get(team.id)?.admin}<span class="role admin">
							{zh ? '管理员' : 'Admin'}
						</span>{:else if members.get(team.id)}<span class="role">{zh ? '成员' : 'Member'}</span>{/if}
				</div>
				<h2 class="row-name">{team.name}</h2>
				<div class="roster">
					<UsersRound size={18} />{team.members?.length ?? 0}
					{zh ? '人' : 'members'}
					<div class="initials" aria-hidden="true">
						{#each team.members?.slice(0, 5) ?? [] as member}<span>
								{[...(member.name || member.username || '?')][0]}
							</span>{/each}
					</div>
				</div>
				<div class="end">
					<small>{formatDate(team.created, lang, zone)}</small>
					{#if members.get(team.id)}
						<button
							class="action"
							onclick={() => nav.go('/teams/' + team.id + '/edit')}
							aria-label={(zh ? '打开团队 ' : 'Open team ') + team.name}
						>
							{zh ? '打开' : 'Open'}<ArrowUpRight size={17} />
						</button>
					{:else}
						<details>
							<summary>{zh ? '查看成员' : 'View members'}</summary>
							{#each team.members ?? [] as member (member.id)}<p class="row-name">
									{member.name} @{member.username}
								</p>{/each}
						</details>
					{/if}
				</div>
			</article>
		{:else}<p class="hint">
				{filter || page > 1
					? zh
						? '没有找到匹配的团队。'
						: 'No teams matched.'
					: zh
						? '还没有团队。创建后可把整个团队添加到项目，集中管理成员。'
						: 'No teams yet. Create one to manage project access for a group.'}
			</p>
		{/each}
	</div>
	<Pager {zh} {page} pages={teams.data.total_pages || 1} change={(n) => (page = n)} />
{/if}

<style>
	.directories {
		display: grid;
		grid-template-columns: repeat(auto-fill, minmax(min(100%, 290px), 1fr));
		gap: 13px;
		margin: 17px 0;
	}
	.directories article {
		display: flex;
		flex-direction: column;
		position: relative;
		padding: 16px 18px;
		gap: 12px;
	}
	.directories article::before {
		content: '';
		position: absolute;
		top: -1px;
		left: -1px;
		width: 40px;
		height: 4px;
		background: var(--ink);
	}
	.directories article:focus-within::before,
	.directories article:hover::before {
		background: var(--blue);
	}
	.identity,
	.roster,
	.end {
		display: flex;
		align-items: center;
		gap: 8px;
		flex-wrap: wrap;
		color: var(--muted);
		font-size: 0.81rem;
	}
	.identity .digits,
	.end small {
		margin-inline-end: auto;
	}
	.roster {
		min-height: 32px;
	}
	.end {
		border-top: 1px solid var(--line);
		margin-top: auto;
		padding-top: 8px;
	}
	.initials {
		display: flex;
		margin-inline-start: auto;
	}
	.initials span {
		display: grid;
		place-items: center;
		min-width: 28px;
		aspect-ratio: 1;
		border: 2px solid var(--surface);
		background: var(--paper);
		color: var(--ink);
		border-radius: 50%;
		margin-inline-start: -6px;
	}
	.initials span:nth-child(odd) {
		background: color-mix(in srgb, var(--blue) 12%, var(--surface));
	}
	h2 {
		margin: 0 auto 6px 0;
		font-size: 1.35rem;
	}
	details {
		min-width: 0;
	}
	summary {
		cursor: pointer;
		padding: 12px 0;
	}
	details[open] {
		width: 100%;
		max-height: 210px;
		overflow: auto;
	}
</style>
