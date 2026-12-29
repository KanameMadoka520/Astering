<script lang="ts">
	import { localize } from '../i18n/messages.svelte'
	import { createQuery } from '@tanstack/svelte-query'
	import { ArrowLeft, RefreshCw, ShieldCheck, UsersRound, UserRound, Link2 } from '@lucide/svelte'
	import { projectURL } from '../core/navigation.svelte'
	import { Failure } from '../core/session'
	import { display, parents, type ProjectContext, type Tab } from './model'
	import { capabilities, grants, project as read } from './service'
	import Issue from '../shell/Issue.svelte'
	import Access from './Access.svelte'
	import './sharing.css'
	import '../drive/controls.css'
	let { nav, session, lang, project, projects }: ProjectContext = $props()
	let zh = $derived(lang === 'zh-CN')
	const info = createQuery(() => capabilities(session))
	const record = createQuery(() => read(session, project.id!))
	let data = $derived(record.data)
	let ancestry = $derived(parents(data ?? project, projects))
	let tab = $state<Tab>('user')
	let locked = $derived(data?.is_archived || ancestry.list.some((p) => p.is_archived))
	let selected = $derived(tab === 'link' && !info.data?.links ? 'user' : tab)
	let version = $state(0)
	let verifyingOwnAccess = $state(false)
	let verificationError = $state.raw<unknown>()
	let canConfirmPrivate = $derived(
		!!data?.id &&
			!!data.owner?.id &&
			data.owner.id === session.user.id &&
			record.isSuccess &&
			!record.isFetching &&
			!locked &&
			!ancestry.incomplete &&
			ancestry.list.every((p) => p.owner?.id === data?.owner?.id) &&
			info.isSuccess &&
			!info.isFetching,
	)
	const privateAccess = createQuery(() => {
		const id = data?.id
		const owner = data?.owner?.id
		const ancestors = ancestry.list
		const links = info.data?.links
		return {
			queryKey: ['sharing', 'private-access', id, owner, ancestors.map((p) => p.id), links, version],
			enabled: canConfirmPrivate,
			retry: false,
			gcTime: 0,
			queryFn: async ({ signal }) => {
				for (const project of [id!, ...ancestors.map((p) => p.id!)]) {
					signal.throwIfAborted()
					const users = await session.cache.fetchQuery(grants(session, project, 'user', '', 1))
					if (users.total > users.items.length || users.items.some((entry) => entry.item.id !== owner))
						return false
					signal.throwIfAborted()
					const teams = await session.cache.fetchQuery(grants(session, project, 'team', '', 1))
					if (teams.total > 0) return false
				}
				if (!links) return true
				signal.throwIfAborted()
				return (await session.cache.fetchQuery(grants(session, id!, 'link', '', 1))).total === 0
			},
		}
	})
	const openingViews = new WeakMap<typeof session, Map<number, number>>()
	function linkViews() {
		let views = openingViews.get(session)
		if (!views) {
			views = new Map()
			openingViews.set(session, views)
		}
		return views
	}
	async function refresh(ownAccessChanged = false) {
		if (ownAccessChanged || verifyingOwnAccess) {
			verifyingOwnAccess = true
			verificationError = undefined
			const path = nav.url.pathname
			const query = read(session, project.id!)
			try {
				const updated = await query.queryFn({ signal: session.signal })
				if (session.signal.aborted || nav.url.pathname !== path) return
				verifyingOwnAccess = false
				if (updated.max_permission !== 2) {
					nav.go(projectURL(updated, session.user.settings), true)
					return
				}
				session.cache.setQueryData(query.queryKey, updated)
			} catch (error) {
				if (session.signal.aborted || nav.url.pathname !== path) return
				if (error instanceof Failure && [401, 403, 404].includes(error.status)) nav.go('/', true)
				else verificationError = error
				return
			}
		} else await record.refetch()
		if (!session.signal.aborted) version++
	}
</script>

<section
	class="sharing-ui drive-ui"
	aria-label={localize('project.share.header', zh ? '项目共享' : 'Project sharing')}
>
	<div
		class="sharing-sheet"
		data-voice-reference={data?.max_permission === 2 &&
		!locked &&
		!verificationError &&
		!verifyingOwnAccess &&
		!record.isError
			? '/projects/' + data.id
			: undefined}
	>
		<header class="sharing-head">
			<div>
				<button class="action" onclick={() => nav.go(projectURL(project))}>
					<ArrowLeft size={16} /><span class="return-project">{project.title}</span>
				</button>
				<h1>{localize('project.share.header', zh ? '项目共享' : 'Project sharing')}</h1>
			</div>
			{#if data?.owner && !record.isError}
				<div class="owner">
					<ShieldCheck size={18} />{zh ? '项目所有者' : 'Project owner'}<strong class="row-name">
						{display(data.owner)}
					</strong>
				</div>
			{/if}
		</header>
		{#if verificationError}<Issue {lang} error={verificationError} retry={() => refresh()} />
		{:else if verifyingOwnAccess}<p role="status">
				{zh ? '正在核对你的访问权限…' : 'Checking your access…'}
			</p>
		{:else if record.isError}<Issue {lang} error={record.error} retry={() => refresh()} />
		{:else if !data}<p role="status">{zh ? '正在核实项目权限…' : 'Checking project permissions…'}</p>
		{:else if data.max_permission !== 2 || locked}
			<p class="notice">
				{locked
					? zh
						? '项目或上级项目已归档，无法更改共享设置。'
						: 'This project or a parent is archived. Sharing cannot be changed.'
					: zh
						? '只有项目管理员可以调整共享设置。'
						: 'Only project admins can manage sharing.'}
			</p>
		{:else}
			{#if canConfirmPrivate && privateAccess.isSuccess && !privateAccess.isFetching && privateAccess.data}
				<p class="notice">
					{zh
						? '你尚未直接或通过上级项目与他人共享此项目。'
						: 'Not shared with anyone else, directly or through a parent project.'}
				</p>
			{/if}
			<div class="sharing-actions selection" role="group" aria-label={zh ? '共享方式' : 'Access types'}>
				<button class="action" aria-pressed={selected === 'user'} onclick={() => (tab = 'user')}>
					<UserRound size={17} />{localize('admin.labels.users', zh ? '用户' : 'Users')}
				</button>
				<button class="action" aria-pressed={selected === 'team'} onclick={() => (tab = 'team')}>
					<UsersRound size={17} />{localize('team.title', zh ? '团队' : 'Teams')}
				</button>
				{#if info.data?.links}
					<button class="action" aria-pressed={selected === 'link'} onclick={() => (tab = 'link')}>
						<Link2 size={17} />{localize('project.share.links.title', zh ? '链接' : 'Links')}
					</button>
				{:else if info.isError}<button class="action" onclick={() => info.refetch()}>
						<RefreshCw size={17} />{zh ? '重试读取链接设置' : 'Retry link settings'}
					</button>{/if}
			</div>
			{#key session}
				{#key project.id + '-' + selected + '-' + version}
					<Access
						{nav}
						{session}
						{lang}
						project={data}
						{projects}
						tab={selected}
						{refresh}
						openingViews={linkViews()}
					/>
				{/key}
			{/key}
		{/if}
	</div>
</section>

<style>
	.owner {
		min-width: 0;
		max-width: 100%;
		display: flex;
		align-items: center;
		gap: 7px;
		flex-wrap: wrap;
		font-size: 0.82rem;
		color: var(--muted);
	}
	.owner strong {
		color: var(--ink);
	}
	.return-project {
		max-width: min(63cqw, 430px);
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.selection {
		margin-bottom: 13px;
		gap: 4px;
	}
	.selection button {
		padding: 9px 16px;
	}
	.selection button[aria-pressed='true'] {
		background: var(--ink);
		color: var(--surface);
	}
	.selection button[aria-pressed='true']:hover:not(:disabled) {
		background: var(--ink);
	}
	@container sharing (max-width:580px) {
		.selection button {
			padding: 7px 8px;
			flex: 1;
		}
		.owner {
			min-width: 0;
			max-width: 100%;
			width: 100%;
			margin-top: 5px;
		}
	}
</style>
