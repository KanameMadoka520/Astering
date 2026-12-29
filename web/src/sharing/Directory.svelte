<script lang="ts">
	import { localize } from '../i18n/messages.svelte'
	import { createQuery } from '@tanstack/svelte-query'
	import { ArrowUpRight, UsersRound, Globe2, RefreshCw, Search } from '@lucide/svelte'
	import { type Context } from './model'
	import { directory } from './service'
	import Pager from './Pager.svelte'
	import Issue from '../shell/Issue.svelte'
	import { formatDate } from '../drive/model'
	import { zoneFor } from '../history/dates'
	import { pageNumber, reconcilePage, showPage } from '../core/pageNumber'
	let { session, lang, nav, allowPublic }: Context & { allowPublic: boolean } = $props()
	let zh = $derived(lang === 'zh-CN')
	let zone = $derived(zoneFor(session.user.settings?.timezone))
	let filter = $state(''),
		query = $state(''),
		localPage = $state(1),
		include = $state(false)
	let limited = $derived(!!query || (allowPublic && include))
	let page = $derived(limited ? localPage : pageNumber(nav.url.searchParams.get('page')))
	function changePage(next: number) {
		if (limited) localPage = next
		else showPage(nav, next)
	}
	const teams = createQuery(() => directory(session, query, allowPublic && include, page))
	$effect(() => {
		if (!teams.isSuccess || teams.isFetching) return
		const available = Math.max(1, teams.data.total_pages ?? 1)
		if (!limited) reconcilePage(nav, available)
		else if (localPage > available) localPage = available
	})
	let members = $derived(
		new Map(teams.data?.items?.map((t) => [t.id, t.members?.find((m) => m.id === session.user.id)])),
	)
	$effect(() => {
		const q = filter.trim()
		const timer = setTimeout(() => {
			if (q !== query) {
				query = q
				localPage = 1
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
			<input type="checkbox" bind:checked={include} onchange={() => (localPage = 1)} />{zh
				? '包含公开团队'
				: 'Include public teams'}
		</label>{/if}
	<span class="digits">
		{teams.isError ? '–' : (teams.data?.total ?? '–')}
		{zh ? '个团队' : !teams.isError && teams.data?.total === 1 ? 'team' : 'teams'}
	</span>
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
					{#if team.is_public && allowPublic}<Globe2 size={15} />{localize(
							'team.attributes.isPublic',
							zh ? '公开' : 'Public',
						)}{/if}
					{#if members.get(team.id)?.admin}<span class="role admin">
							{localize('team.attributes.admin', zh ? '管理员' : 'Admin')}
						</span>{:else if members.get(team.id)}<span class="role">
							{localize('team.attributes.member', zh ? '成员' : 'Member')}
						</span>{/if}
				</div>
				<h2 class="row-name">{team.name}</h2>
				<div class="roster">
					<UsersRound size={18} />{team.members?.length ?? 0}
					{zh ? '人' : team.members?.length === 1 ? 'member' : 'members'}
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
							<summary>{zh ? '如何加入 · 查看成员' : 'How to join · View members'}</summary>
							<p class="instructions">
								{zh ? '请联系团队管理员，提供你的用户名 ' : 'Ask a team admin to add your username '}
								<bdi>{session.user.username}</bdi>{zh
									? '。添加后刷新团队列表即可打开。'
									: '. Then refresh this list to open the team.'}
							</p>
							{#each team.members ?? [] as member (member.id)}<p class="row-name person">
									{#if member.admin}<span class="role admin">
											{localize('team.attributes.admin', zh ? '管理员' : 'Admin')}
										</span>{/if}
									{member.name || ''} @{member.username}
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
						? '你还没有加入团队。请团队管理员添加你的用户名，或新建团队来共享项目。'
						: 'No teams yet. Ask a team admin to add your username, or create a team to share projects.'}
			</p>
		{/each}
	</div>
	<Pager {zh} {page} pages={teams.data.total_pages || 1} change={changePage} />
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
		max-height: max(230px, 48dvh);
		overflow: auto;
	}
	.instructions {
		margin: 0;
		padding: 10px 12px;
		border-inline-start: 3px solid var(--accent);
		background: var(--paper);
		overflow-wrap: anywhere;
		line-height: 1.65;
	}
	bdi {
		user-select: all;
		font: 650 0.88rem var(--mono);
		color: var(--ink);
	}
	.person {
		margin: 0;
		padding-block: 10px;
		border-bottom: 1px solid var(--line);
	}
</style>
