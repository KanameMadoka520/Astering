<script lang="ts">
	import { createQuery } from '@tanstack/svelte-query'
	import { ArrowLeft, RefreshCw, ShieldCheck, UsersRound, UserRound, Link2 } from '@lucide/svelte'
	import { projectURL } from '../core/navigation.svelte'
	import { display, parents, type ProjectContext, type Tab } from './model'
	import { capabilities, project as read } from './service'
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
	async function refresh() {
		await record.refetch()
		version++
	}
</script>

<section class="sharing-ui drive-ui" aria-label={zh ? '项目共享' : 'Project sharing'}>
	<div class="sharing-sheet">
		<header class="sharing-head">
			<div>
				<button class="action" onclick={() => nav.go(projectURL(project))}>
					<ArrowLeft size={16} /><span class="return-project">{project.title}</span>
				</button>
				<h1>{zh ? '项目共享' : 'Project sharing'}</h1>
			</div>
			{#if data?.owner && !record.isError}
				<div class="owner">
					<ShieldCheck size={18} />{zh ? '项目所有者' : 'Project owner'}<strong class="row-name">
						{display(data.owner)}
					</strong>
				</div>
			{/if}
		</header>
		{#if record.isError}<Issue {lang} error={record.error} retry={refresh} />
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
			<div class="sharing-actions selection" role="group" aria-label={zh ? '共享方式' : 'Access types'}>
				<button class="action" aria-pressed={selected === 'user'} onclick={() => (tab = 'user')}>
					<UserRound size={17} />{zh ? '用户' : 'Users'}
				</button>
				<button class="action" aria-pressed={selected === 'team'} onclick={() => (tab = 'team')}>
					<UsersRound size={17} />{zh ? '团队' : 'Teams'}
				</button>
				{#if info.data?.links}
					<button class="action" aria-pressed={selected === 'link'} onclick={() => (tab = 'link')}>
						<Link2 size={17} />{zh ? '链接' : 'Links'}
					</button>
				{:else if info.isError}<button class="action" onclick={() => info.refetch()}>
						<RefreshCw size={17} />{zh ? '重试读取链接设置' : 'Retry link settings'}
					</button>{/if}
			</div>
			{#key session}
				{#key project.id + '-' + selected + '-' + version}
					<Access {nav} {session} {lang} project={data} {projects} tab={selected} {refresh} />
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
