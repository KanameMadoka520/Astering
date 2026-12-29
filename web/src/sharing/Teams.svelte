<script lang="ts">
	import { localize } from '../i18n/messages.svelte'
	import { createQuery } from '@tanstack/svelte-query'
	import { ArrowLeft, Plus, UsersRound } from '@lucide/svelte'
	import { type Context, route } from './model'
	import { capabilities } from './service'
	import Directory from './Directory.svelte'
	import Team from './Team.svelte'
	import Profile from './Profile.svelte'
	import './sharing.css'
	import '../drive/controls.css'
	let { nav, session, lang }: Context = $props()
	let zh = $derived(lang === 'zh-CN')
	let selected = $derived(route(nav.url.pathname))
	const info = createQuery(() => capabilities(session))
	let allowPublic = $derived(!info.isError && !!info.data?.publicTeams)
</script>

{#key session}
	<section class="sharing-ui drive-ui" aria-label={localize('team.title', zh ? '团队' : 'Teams')}>
		{#key selected}
			<div class="sharing-sheet">
				<header class={['sharing-head', { inside: selected !== 'directory' }]}>
					<div>
						{#if selected !== 'directory'}<button class="action" onclick={() => nav.go('/teams')}>
								<ArrowLeft size={16} />{zh ? '全部团队' : 'All teams'}
							</button>
						{:else}<span class="overline">
								<UsersRound size={15} />{zh ? '协作名录' : 'People directory'}
							</span>{/if}
						<h1>
							{selected === 'directory'
								? localize('team.title', zh ? '团队' : 'Teams')
								: selected === 'new'
									? localize('quickActions.cmds.newTeam', zh ? '新建团队' : 'New team')
									: zh
										? '团队资料'
										: 'Team profile'}
						</h1>
					</div>
					{#if selected === 'directory'}<button class="action solid" onclick={() => nav.go('/teams/new')}>
							<Plus size={16} />{localize('quickActions.cmds.newTeam', zh ? '新建团队' : 'New team')}
						</button>{/if}
				</header>
				{#if info.isError}
					<div class="sharing-actions">
						<p role="alert" class="notice">
							{zh ? '无法确认本站是否开放公开名录。' : 'Could not check if this site has a public directory.'}
						</p>
						<button class="action frame" disabled={info.isFetching} onclick={() => info.refetch()}>
							{zh ? '重新检查' : 'Check again'}
						</button>
					</div>
				{/if}
				{#if selected === 'directory'}<Directory {session} {lang} {nav} {allowPublic} />
				{:else if selected === 'new'}<Profile {session} {lang} {nav} {allowPublic} />
				{:else}<Team id={selected} {session} {lang} {nav} {allowPublic} />{/if}
			</div>
		{/key}
	</section>
{/key}
