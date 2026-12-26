<script lang="ts">
	import { Trash2, Ellipsis, History, Share2, PanelsTopLeft, Settings2 } from '@lucide/svelte'
	import type { Navigation } from '../core/navigation.svelte'
	import { projectURL } from '../core/navigation.svelte'
	import type { Lang, Project } from '../board/types'
	import Modal from '../drive/Modal.svelte'
	import type { Session } from '../core/session'
	let deleting = $state(false)
	let { nav, project, lang, session }: { session: Session; nav: Navigation; project: Project; lang: Lang } =
		$props()
	let open = $state(false)
	let zh = $derived(lang === 'zh-CN')
	let title = $derived(zh ? '项目操作' : 'Project actions')
	let admin = $derived(project.max_permission === 2 && !project.is_archived)
	let path = $derived('/projects/' + project.id)
	let options = $derived([
		{
			href: projectURL(project),
			label: zh ? '打开项目' : 'Open project',
			hint: zh ? '返回项目的默认视图' : 'Return to the default view',
			icon: PanelsTopLeft,
		},
		{
			href: path + '/versions',
			label: zh ? '历史版本' : 'Version history',
			hint: zh ? '查看项目内容和变更记录' : 'Browse saved versions and changes',
			icon: History,
		},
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

{#if deleting && project.id}
	{#await import('./RemoveProject.svelte')}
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
	button.remove {
		display: flex;
		align-items: center;
		gap: 12px;
		padding: 12px;
		color: var(--ink);
		background: var(--paper);
		border: 1px solid var(--line);
		text-decoration: none;
	}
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
