<script lang="ts">
	import { openView } from '../core/viewLoader'
	import Subscribe from '../notifications/Subscribe.svelte'
	import { createQuery } from '@tanstack/svelte-query'
	import { info } from '@sdk/sdk.gen'
	import { hasImage, writable } from '../backdrops/model'
	import {
		Copy,
		FolderOpen,
		Image,
		Pin,
		Trash2,
		Ellipsis,
		History,
		Share2,
		Webhook,
		PanelsTopLeft,
		Settings2,
	} from '@lucide/svelte'
	import type { Navigation } from '../core/navigation.svelte'
	import { projectURL } from '../core/navigation.svelte'
	import type { Lang, Project } from '../board/types'
	import Modal from '../drive/Modal.svelte'
	import type { Session } from '../core/session'
	let deleting = $state(false),
		copying = $state(false)
	let { nav, project, lang, session }: { session: Session; nav: Navigation; project: Project; lang: Lang } =
		$props()
	let open = $state(false)
	let zh = $derived(lang === 'zh-CN')
	let title = $derived(zh ? '项目操作' : 'Project actions')
	let admin = $derived(project.max_permission === 2 && !project.is_archived)
	let path = $derived('/projects/' + project.id)
	let isDefault = $derived(session.user.settings?.default_project_id === project.id)
	let changing = $state(false),
		failed = $state(false)
	let projectPage = $derived(nav.current.name === 'project' || nav.current.name === 'background')
	const providers = createQuery(() => ({
		queryKey: ['settings', 'capabilities'],
		enabled: open && !session.guest && writable(project),
		staleTime: 60000,
		queryFn: async ({ signal }) => (await info({ client: session.client, signal })).data,
	}))
	async function chooseDefault() {
		if (changing || session.guest || !writable(project)) return
		changing = true
		failed = false
		try {
			const { store } = await import('../settings/service')
			await store(session, { default_project_id: isDefault ? 0 : project.id }, session.signal)
		} catch {
			failed = true
		} finally {
			changing = false
		}
	}
	let options = $derived([
		{
			href: projectURL(project, session.user.settings),
			label: zh ? '打开项目' : 'Open project',
			hint: zh ? '返回项目的默认视图' : 'Return to the default view',
			icon: PanelsTopLeft,
		},
		{
			href: path + '/info',
			label: zh ? '项目说明' : 'Project information',
			hint: zh ? '查看说明、上级项目与子项目' : 'Description, parent and subprojects',
			icon: FolderOpen,
		},
		{
			href: path + '/versions',
			label: zh ? '历史版本' : 'Version history',
			hint: zh ? '查看项目内容和变更记录' : 'Browse saved versions and changes',
			icon: History,
		},
		...(projectPage &&
		!session.guest &&
		(hasImage(project) || (writable(project) && providers.data?.enabled_background_providers?.length))
			? [
					{
						href: path + '/settings/background',
						label: zh ? '项目背景' : 'Project background',
						hint: zh ? '预览项目封面和背景' : 'Preview this project’s cover and background',
						icon: Image,
					},
				]
			: []),
		...(!session.guest && writable(project) && !providers.isError && providers.data?.webhooks_enabled
			? [
					{
						href: path + '/settings/webhooks',
						label: zh ? '项目 Webhook' : 'Project webhooks',
						hint: zh ? '向外部服务发送项目事件' : 'Forward project events to other services',
						icon: Webhook,
					},
				]
			: []),
		...(admin
			? [
					{
						href: path + '/settings/share',
						label: zh ? '项目共享' : 'Project sharing',
						hint: zh ? '管理成员、团队和分享链接' : 'Manage people, teams and guest links',
						icon: Share2,
					},
					{
						href: path + '/settings/views',
						label: zh ? '管理视图' : 'Manage views',
						hint: zh ? '配置栏目和任务筛选条件' : 'Configure columns and filters',
						icon: Settings2,
					},
				]
			: []),
	])
	function go(e: MouseEvent, url: string) {
		if (e.altKey || e.shiftKey || e.ctrlKey || e.metaKey || e.button !== 0) return
		e.preventDefault()
		open = false
		nav.go(url)
	}
</script>

<button
	class="icon-key"
	aria-label={title}
	{title}
	aria-haspopup="dialog"
	aria-expanded={open}
	onclick={() => (open = true)}
>
	<Ellipsis size={20} />
</button>
{#if open}
	<Modal title={project.title || title} kicker={title} {lang} close={() => (open = false)}>
		<div class="options">
			{#each options as option (option.href)}
				<a
					aria-label={option.label}
					href={option.href}
					onclick={(e) => go(e, option.href)}
					aria-current={nav.url.pathname === option.href ? 'page' : undefined}
				>
					<option.icon size={19} />
					<span><strong>{option.label}</strong><small>{option.hint}</small></span>
				</a>
			{/each}
			{#if !session.guest && !project.is_archived && project.id && project.id > 0}
				<Subscribe kind="project" id={project.id} {lang} {session} subscription={project.subscription} />
			{/if}
			{#if !session.guest && project.id! > 0}
				<button
					class="personal"
					data-copy-project
					onclick={() => {
						open = false
						copying = true
					}}
				>
					<Copy size={19} /><span>
						<strong>{zh ? '复制项目' : 'Duplicate project'}</strong>
						<small>{zh ? '选择副本位置和共享范围' : 'Choose a destination and sharing options'}</small>
					</span>
				</button>
			{/if}
			{#if writable(project) && !session.guest}
				<button class="personal" disabled={changing} aria-pressed={isDefault} onclick={chooseDefault}>
					<Pin size={19} /><span>
						<strong>
							{isDefault
								? zh
									? '取消默认项目'
									: 'Unset default project'
								: zh
									? '设为默认项目'
									: 'Set as default project'}
						</strong>
						<small>
							{failed
								? zh
									? '设置未保存，请重试。'
									: 'Could not save. Try again.'
								: zh
									? '仅影响自己的新建任务首选项目'
									: 'Only changes your personal default for new tasks'}
						</small>
					</span>
				</button>
			{/if}
			{#if admin && !session.guest}
				<button
					class="remove"
					onclick={() => {
						open = false
						deleting = true
					}}
				>
					<Trash2 size={19} /><span>
						<strong>{zh ? '删除项目' : 'Delete project'}</strong><small>
							{zh ? '先核对包含的子项目和任务' : 'Review included projects and tasks first'}
						</small>
					</span>
				</button>
			{/if}
		</div>
	</Modal>
{/if}

{#if copying}
	{#await openView('workspace/CopyProject', () => import('../workspace/CopyProject.svelte'))}
		<Modal
			title={zh ? '复制项目' : 'Duplicate project'}
			kicker="AST / COPY"
			{lang}
			close={() => (copying = false)}
		>
			{zh ? '正在准备…' : 'Preparing…'}
		</Modal>
	{:then page}
		<page.default {project} {session} {lang} {nav} close={() => (copying = false)} />
	{:catch}
		<Modal
			title={zh ? '复制项目' : 'Duplicate project'}
			kicker="AST / COPY"
			{lang}
			close={() => (copying = false)}
		>
			{zh ? '加载失败，请重试。' : 'Could not load. Try again.'}
		</Modal>
	{/await}
{/if}
{#if deleting && project.id}
	{#await openView('shell/RemoveProject', () => import('./RemoveProject.svelte'))}
		<Modal
			title={zh ? '删除项目' : 'Delete project'}
			kicker="PROJECT"
			{lang}
			close={() => (deleting = false)}
		>
			<p role="status">{zh ? '正在打开确认窗口…' : 'Opening confirmation…'}</p>
		</Modal>
	{:then page}
		<page.default {nav} {session} {lang} id={project.id} close={() => (deleting = false)} />
	{:catch}
		<Modal
			title={zh ? '删除项目' : 'Delete project'}
			kicker="PROJECT"
			{lang}
			close={() => (deleting = false)}
		>
			<p role="alert">
				{zh ? '未能打开确认窗口，项目未删除。' : 'The confirmation could not open. No project was deleted.'}
			</p>
		</Modal>
	{/await}
{/if}

<style>
	.options .remove {
		color: var(--error);
		text-align: start;
		font: inherit;
	}
	.remove:hover {
		border-color: var(--error);
	}

	.options {
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(min(14rem, 100%), 1fr));
		gap: 7px;
	}
	a,
	button.personal,
	button.remove {
		text-align: start;
		font: inherit;
		display: flex;
		align-items: center;
		gap: 12px;
		padding: 12px;
		color: var(--ink);
		background: var(--paper);
		border: 1px solid var(--line);
		text-decoration: none;
	}
	button.personal:hover,
	button.personal[aria-pressed='true'],
	a:hover,
	a[aria-current='page'] {
		border-color: var(--ink);
	}
	a[aria-current='page'] {
		box-shadow: inset 4px 0 var(--blue);
	}
	small {
		display: block;
		color: var(--muted);
		margin-top: 2px;
		line-height: 1.55;
	}
</style>
